param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$FixtureOnly)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$base = Join-Path $dir 'native-base'
$sample = Join-Path $dir 'arrow-edge-paragraph-spacing.pptx'
& (Join-Path $PSScriptRoot 'verify-arrow-anchor-center.ps1') -OutputDirectory $base -FixtureOnly
Copy-Item -LiteralPath (Join-Path $base 'arrow-anchor-reference.pptx') -Destination $sample

Add-Type -AssemblyName System.IO.Compression.FileSystem
$drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
$presentation = 'http://schemas.openxmlformats.org/presentationml/2006/main'
$archive = [System.IO.Compression.ZipFile]::Open($sample, [System.IO.Compression.ZipArchiveMode]::Update)
try {
    for ($slideNumber = 1; $slideNumber -le 2; $slideNumber++) {
        $entry = $archive.GetEntry("ppt/slides/slide$slideNumber.xml")
        $doc = New-Object System.Xml.XmlDocument
        $doc.PreserveWhitespace = $true
        $stream = $entry.Open()
        try { $doc.Load($stream) } finally { $stream.Dispose() }
        $index = 0
        foreach ($body in $doc.GetElementsByTagName('txBody', $presentation)) {
            $properties = $body['bodyPr', $drawing]
            $properties.RemoveAttribute('anchorCtr')
            $properties.SetAttribute('anchor', @('t','ctr','b')[$index % 3])
            $properties.SetAttribute('spcFirstLastPara', [string]($slideNumber - 1))
            $index++
            foreach ($paragraph in $body.GetElementsByTagName('p', $drawing)) {
                $flow = $paragraph['pPr', $drawing]
                if (!$flow) {
                    $flow = $doc.CreateElement('a', 'pPr', $drawing)
                    $null = $paragraph.PrependChild($flow)
                }
                foreach ($spacing in @(@('spcBef','800'), @('spcAft','600'))) {
                    $element = $doc.CreateElement('a', $spacing[0], $drawing)
                    $value = $doc.CreateElement('a', 'spcPts', $drawing)
                    $value.SetAttribute('val', $spacing[1])
                    $null = $element.AppendChild($value)
                    $null = $flow.AppendChild($element)
                }
            }
        }
        if ($index -ne 6) { throw '原生段落间距样本缺少形状' }
        $stream = $entry.Open()
        try { $stream.SetLength(0); $doc.Save($stream) } finally { $stream.Dispose() }
    }
} finally { $archive.Dispose() }

$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Open($sample, -1, 0, 0)
try {
    $positions = @()
    foreach ($slideNumber in 1,2) {
        $slide = $deck.Slides.Item($slideNumber)
        $page = @()
        for ($index = 1; $index -le 6; $index++) {
            $paragraph = if ($index -eq 3) { 1 } else { 2 }
            $page += $slide.Shapes.Item($index).TextFrame2.TextRange.Paragraphs($paragraph,1).BoundTop
        }
        $positions += ,$page
        $slide.Export((Join-Path $dir "edge-spacing-$slideNumber.png"), 'PNG', 1280, 720)
    }
    $expected = @(8,1,6,8,1,-6)
    for ($i = 0; $i -lt $expected.Count; $i++) {
        if ([Math]::Abs($positions[1][$i] - $positions[0][$i] - $expected[$i]) -gt 0.05) {
            throw "原生第 $($i + 1) 个箭头的首尾段落间距位移不符"
        }
    }
} finally { $deck.Close() }

if ($FixtureOnly) { return }

$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge text-edge-paragraph-spacing
if ($LASTEXITCODE) { throw '首尾段落间距的画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被改写' }
$result = $report | ConvertFrom-Json
$edited = Join-Path $result.work (Split-Path -Leaf $sample)
$deck = $app.Presentations.Open($edited, -1, 0, 0)
try {
    $enabled = $deck.Slides.Item(1).Shapes.Item(1).TextFrame2.TextRange.Paragraphs(2,1)
    $disabled = $deck.Slides.Item(2).Shapes.Item(1).TextFrame2.TextRange.Paragraphs(2,1)
    if ([Math]::Abs($enabled.BoundTop - $positions[1][0]) -gt 0.05 -or
        [Math]::Abs($disabled.BoundTop - $positions[0][0]) -gt 0.05) {
        throw '保存后首尾段落间距与 PowerPoint 原生参考不一致'
    }
    $result | ConvertTo-Json -Depth 6 -Compress
} finally { $deck.Close() }
