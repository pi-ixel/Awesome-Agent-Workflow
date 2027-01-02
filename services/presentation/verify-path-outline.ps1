param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$Rotated,[switch]$Wrapped)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '文字描边路径渐变.pptx'
$app = New-Object -ComObject PowerPoint.Application
$sampleCopy = $null
$separatePages = $Rotated -or $Wrapped
$kinds = if ($separatePages) { @('circle', 'circle', 'rect', 'rect', 'shape', 'shape') } else { @('circle', 'rect', 'shape', 'circle') }
try {
    $deck = $app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth = 720
        $deck.PageSetup.SlideHeight = 405
        $slide = $deck.Slides.Add(1, 12)
        foreach ($i in 0..($kinds.Count - 1)) {
            if ($separatePages) {
                $slide = if ($i -eq 0) { $slide } else { $deck.Slides.Add($i+1, 12) }
                if ($Wrapped) {
                    $shape = $slide.Shapes.AddTextbox(1, 220, 100, 220, 210)
                    $shape.TextFrame2.WordWrap = -1
                    $shape.TextFrame2.AutoSize = 0
                } else {
                    $shape = $slide.Shapes.AddTextbox(1, 145, 160, 380, 80)
                    $shape.Rotation = 30
                }
            } else {
                $shape = $slide.Shapes.AddTextbox(1, 55, (25 + 88 * $i), 540, 80)
            }
            $text = $shape.TextFrame2.TextRange
            $text.Text = 'MHHH HILL'
            $text.Font.Name = 'Arial'
            $text.Font.Size = 50
            $text.Font.Fill.ForeColor.RGB = 0xFFFFFF
            $text.Font.Line.Visible = -1
            $text.Font.Line.Weight = 5
            $text.Font.Line.ForeColor.RGB = 0xFF0000
        }
        $deck.SaveAs($sample, 24)
    } finally { $deck.Close() }

    $zip = [IO.Compression.ZipFile]::Open($sample, [IO.Compression.ZipArchiveMode]::Update)
    try {
        $a = 'http://schemas.openxmlformats.org/drawingml/2006/main'
        foreach ($i in 0..($kinds.Count - 1)) {
            $page = if ($separatePages) { $i + 1 } else { 1 }
            $index = if ($separatePages) { 1 } else { $i + 1 }
            $part = "ppt/slides/slide$page.xml"
            $entry = $zip.GetEntry($part)
            $reader = [IO.StreamReader]::new($entry.Open())
            try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
            $namespaces = [Xml.XmlNamespaceManager]::new($xml.NameTable)
            $namespaces.AddNamespace('a', $a)
            $namespaces.AddNamespace('p', 'http://schemas.openxmlformats.org/presentationml/2006/main')
            $fill = $xml.SelectSingleNode("//p:sp[$index]/p:txBody/a:p/a:r/a:rPr/a:ln/a:solidFill", $namespaces)
            if (!$fill) { throw "第 $index 个文字描边缺少填充" }
            $left = if ($separatePages -or $i -eq 3) { 25000 } else { 50000 }
            $right = 100000 - $left
            $rotation = if ($Rotated -and !$Wrapped -and $i % 2) { 0 } else { 1 }
            $tile = if ($Wrapped -and $i % 2) { '<a:tileRect l="15000" t="25000" r="12000" b="10000"/>' } else { '<a:tileRect/>' }
            $gradient = $xml.CreateDocumentFragment()
            $gradient.InnerXml = "<a:gradFill xmlns:a='$a' rotWithShape='$rotation'><a:gsLst><a:gs pos='0'><a:srgbClr val='F03020'/></a:gs><a:gs pos='100000'><a:srgbClr val='1550F0'/></a:gs></a:gsLst><a:path path='$($kinds[$i])'><a:fillToRect l='$left' t='50000' r='$right' b='50000'/></a:path>$tile</a:gradFill>"
            [void]$fill.ParentNode.ReplaceChild($gradient, $fill)
            $entry.Delete()
            $stream = $zip.CreateEntry($part).Open()
            try { $xml.Save($stream) } finally { $stream.Dispose() }
        }
    } finally { $zip.Dispose() }

    $before = (Get-FileHash -LiteralPath $sample).Hash
    $reference = Join-Path $dir $(if ($separatePages) { "reference-$($kinds.Count).png" } else { 'reference-1.png' })
    $edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
    $deck = $app.Presentations.Open($sample, -1, 0, 0)
    try {
        foreach ($page in 1..$deck.Slides.Count) {
            $deck.Slides.Item($page).Export((Join-Path $dir "reference-$page.png"), 'PNG', 960, 540)
        }
    }
    finally { $deck.Close() }
    $scope = if ($Wrapped) { 'wrapped' } elseif ($Rotated) { 'rotated' } else { 'plain' }
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge rich-path-outline $scope
    if ($LASTEXITCODE) { throw '文字描边路径渐变验收失败' }
    if ((Get-FileHash -LiteralPath $sample).Hash -ne $before) { throw '验收原件被改写' }
    $result = $result | ConvertFrom-Json
    $sampleCopy = Join-Path $result.work (Split-Path -Leaf $sample)
    [pscustomobject]@{
        Canvas = $result.screenshot
        Reference = $reference
        Deviations = $result.deviations
    } | ConvertTo-Json -Depth 4 -Compress
} finally {
    if ($sampleCopy) { Remove-Item -LiteralPath $sampleCopy }
    if (Test-Path -LiteralPath $sample) { Remove-Item -LiteralPath $sample }
}
