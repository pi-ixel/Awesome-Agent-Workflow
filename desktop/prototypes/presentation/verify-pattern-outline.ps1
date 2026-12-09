param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir 'pattern-outline.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $first = $slide.Shapes.AddTextbox(1, 100, 80, 220, 110)
    $second = $slide.Shapes.AddShape(33, 520, 240, 320, 160)
    $second.Rotation = 20
    $shapes = @($first, $second)
    for ($i = 0; $i -lt $shapes.Count; $i++) {
        $shape = $shapes[$i]
        $shape.TextFrame2.AutoSize = 0
        $shape.TextFrame2.TextRange.Text = @('ABCabc','PowerPoint')[ $i ]
        $shape.TextFrame2.TextRange.Font.Name = 'Arial'
        $shape.TextFrame2.TextRange.Font.Size = 38
        $shape.TextFrame2.TextRange.Font.Fill.ForeColor.RGB = 0
        $shape.Fill.ForeColor.RGB = 16119285
        $shape.Line.Visible = 0
    }
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
$archive = [IO.Compression.ZipFile]::Open($sample, [IO.Compression.ZipArchiveMode]::Update)
try {
    $entry = $archive.GetEntry('ppt/slides/slide1.xml')
    $doc = New-Object System.Xml.XmlDocument
    $doc.PreserveWhitespace = $true
    $stream = $entry.Open()
    try { $doc.Load($stream) } finally { $stream.Dispose() }
    $index = 0
    foreach ($run in $doc.GetElementsByTagName('r', $drawing)) {
        $properties = $run['rPr', $drawing]
        $line = $doc.CreateElement('a', 'ln', $drawing)
        $line.SetAttribute('w', '50800')
        $line.SetAttribute('cap', 'rnd')
        $line.InnerXml = if ($index -eq 0) {
            "<a:pattFill xmlns:a='$drawing' prst='pct50'><a:fgClr><a:srgbClr val='FF0000'/></a:fgClr><a:bgClr><a:srgbClr val='0000FF'/></a:bgClr></a:pattFill><a:round xmlns:a='$drawing'/>"
        } else {
            "<a:solidFill xmlns:a='$drawing'><a:srgbClr val='006060'/></a:solidFill><a:round xmlns:a='$drawing'/>"
        }
        $null = $properties.PrependChild($line)
        $index++
    }
    if ($index -ne 2) { throw '样本缺少两个原生文字区间' }
    $stream = $entry.Open()
    try { $stream.SetLength(0); $doc.Save($stream) } finally { $stream.Dispose() }
} finally { $archive.Dispose() }

$deck = $app.Presentations.Open($sample, -1, 0, 0)
try {
    $deck.Slides.Item(1).Export((Join-Path $dir 'pattern-outline-1.png'), 'PNG', 1920, 1080)
} finally { $deck.Close() }
Write-Output $sample
