param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '星形预设.pptx'
$types = 91,92,147,148,93,149,150,94,95,96
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $slide.FollowMasterBackground = 0
    $slide.Background.Fill.ForeColor.RGB = 0xffffff
    for ($i = 0; $i -lt $types.Count; $i++) {
        $shape = $slide.Shapes.AddShape($types[$i], 22 + ($i % 4) * 236, 100 + [Math]::Floor($i / 4) * 145, 176 + $i * 4, 100)
        $shape.Name = "原有星形$($i+1)"
        $shape.Fill.ForeColor.RGB = 0xC17D32
        $shape.Line.Visible = 0
        $shape.Adjustments.Item(1) = 0.30 + $i * 0.008
        if ($i -eq 6) { $shape.Flip(0) }
        $frame = $shape.TextFrame2
        $frame.AutoSize = 0
        $frame.VerticalAnchor = 1
        $frame.MarginLeft = 4
        $frame.MarginTop = 4
        $frame.MarginRight = 4
        $frame.TextRange.Text = 'STAR'
        $frame.TextRange.Font.Name = 'Arial'
        $frame.TextRange.Font.Size = 13
        $frame.TextRange.Font.Fill.ForeColor.RGB = 0x151515
        $frame.TextRange.ParagraphFormat.Alignment = 1
    }
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open($sample, [IO.Compression.ZipArchiveMode]::Update)
try {
    $entryName = 'ppt/slides/slide1.xml'
    $entry = $zip.GetEntry($entryName)
    $xml = [xml]::new()
    $stream = $entry.Open()
    try { $xml.Load($stream) } finally { $stream.Dispose() }
    $namespace = 'http://schemas.openxmlformats.org/drawingml/2006/main'
    $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
    $ns.AddNamespace('a', $namespace)
    $list = $xml.SelectSingleNode('//a:prstGeom[@prst="star5"]/a:avLst', $ns)
    foreach ($factor in @{hf=102000;vf=105000}.GetEnumerator()) {
        $guide = $list.SelectSingleNode("a:gd[@name='$($factor.Key)']", $ns)
        if (!$guide) {
            $guide = $xml.CreateElement('a', 'gd', $namespace)
            $guide.SetAttribute('name', $factor.Key)
            $null = $list.AppendChild($guide)
        }
        $guide.SetAttribute('fmla', "val $($factor.Value)")
    }
    $entry.Delete()
    $stream = $zip.CreateEntry($entryName).Open()
    try { $xml.Save($stream) } finally { $stream.Dispose() }
} finally { $zip.Dispose() }

$deck = $app.Presentations.Open($sample, -1, 0, 0)
try { $deck.Slides.Item(1).Export((Join-Path $dir 'reference-1.png'), 'PNG', 1440, 810) }
finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'star-shapes'
if ($LASTEXITCODE) { throw '星形预设验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    $maxPortError = 0.0
    for ($i = 0; $i -lt $types.Count; $i++) {
        $shape = $shapes.Item($i + 1)
        if ($shape.AutoShapeType -ne $types[$i] -or $shape.TextFrame.TextRange.Text -ne 'STAR') {
            throw "第 $($i+1) 个星形预设内容不符"
        }
        $ports = $result.ports[$i]
        if ($shape.ConnectionSiteCount -ne $ports.Count) { throw "第 $($i+1) 个星形连接点数量不符" }
        for ($site = 0; $site -lt $ports.Count; $site++) {
            $probe = $shapes.AddConnector(1, 0, 0, 960, 540)
            try {
                $probe.ConnectorFormat.BeginConnect($shape, $site + 1)
                $x = if ($probe.HorizontalFlip) { $probe.Left + $probe.Width } else { $probe.Left }
                $y = if ($probe.VerticalFlip) { $probe.Top + $probe.Height } else { $probe.Top }
                $deviation = [Math]::Max([Math]::Abs($x - $ports[$site][0]), [Math]::Abs($y - $ports[$site][1]))
                if ($deviation -gt 0.015) { throw "星形 $($i+1) 连接点 $($site+1) 偏差 $deviation pt，参考 ($x, $y)，原型 ($($ports[$site] -join ', '))" }
                $maxPortError = [Math]::Max($maxPortError, $deviation)
            } finally { $probe.Delete() }
        }
    }
    if ($shapes.Count -ne 12 -or $shapes.Item(11).AutoShapeType -ne 93 -or $shapes.Item(12).AutoShapeType -ne 96 -or
        [Math]::Abs($shapes.Item(1).Adjustments.Item(1) - 0.29) -gt 0.0001 -or
        [Math]::Abs($shapes.Item(2).Adjustments.Item(1) - 0.31) -gt 0.0001) {
        throw 'PowerPoint 重开的星形预设或内凹半径不符'
    }
    $result | Add-Member -NotePropertyName maxPortError -NotePropertyValue $maxPortError
} finally { $deck.Close() }
$result | Select-Object saved, work, scores, maxTextError, maxPortError | ConvertTo-Json -Depth 5 -Compress
