param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir 'stacked-outline.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    foreach ($case in @(
        @('Horizontal', 'ABCD', 72, 80, 0),
        @('Stacked', 'ABCD', 352, 80, 0),
        @('Reverse stack', 'WXYZ', 608, 80, 0),
        @('Sideways', 'ABCD', 352, 318, -10)
    )) {
        $name, $text, $left, $top, $rotation = $case
        $shape = $slide.Shapes.AddTextbox(1, $left, $top, 158, 146)
        $shape.Name = $name
        $shape.Fill.ForeColor.RGB = 16119285
        $shape.Line.Visible = 0
        $shape.Rotation = $rotation
        $frame = $shape.TextFrame2
        $frame.AutoSize = 0
        $frame.WordWrap = 0
        $frame.TextRange.Text = $text
        $frame.TextRange.Font.Name = 'Arial'
        $frame.TextRange.Font.Size = 23
        $frame.TextRange.Font.Fill.ForeColor.RGB = 0
    }
    $groupAnchor = $slide.Shapes.AddShape(1, 600, 72, 12, 12)
    $groupAnchor.Name = 'Invisible'
    $groupAnchor.Fill.Visible = 0
    $groupAnchor.Line.Visible = 0
    $group = $slide.Shapes.Range(@('Reverse stack','Invisible')).Group()
    $group.Rotation = 20
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
$presentation = 'http://schemas.openxmlformats.org/presentationml/2006/main'
$archive = [IO.Compression.ZipFile]::Open($sample, [IO.Compression.ZipArchiveMode]::Update)
try {
    $entry = $archive.GetEntry('ppt/slides/slide1.xml')
    $doc = New-Object System.Xml.XmlDocument
    $doc.PreserveWhitespace = $true
    $stream = $entry.Open()
    try { $doc.Load($stream) } finally { $stream.Dispose() }
    $orientations = @{
        'Horizontal' = 'horz'
        'Stacked' = 'wordArtVert'
        'Reverse stack' = 'wordArtVertRtl'
        'Sideways' = 'mongolianVert'
    }
    $count = 0
    foreach ($shape in $doc.GetElementsByTagName('sp', $presentation)) {
        $name = $shape['nvSpPr', $presentation]['cNvPr', $presentation].GetAttribute('name')
        if (!$orientations.ContainsKey($name)) { continue }
        $shape['txBody', $presentation]['bodyPr', $drawing].SetAttribute('vert', $orientations[$name])
        $count++
    }
    if ($count -ne $orientations.Count) { throw '原生样本形状数量不一致' }
    foreach ($run in $doc.GetElementsByTagName('r', $drawing)) {
        $properties = $run['rPr', $drawing]
        $line = $doc.CreateElement('a', 'ln', $drawing)
        $line.SetAttribute('w', '38100')
        $line.InnerXml = "<a:gradFill xmlns:a='$drawing'><a:gsLst><a:gs pos='0'><a:srgbClr val='E02020'/></a:gs><a:gs pos='100000'><a:srgbClr val='1545D8'/></a:gs></a:gsLst><a:lin ang='0' scaled='0'/></a:gradFill><a:round xmlns:a='$drawing'/>"
        $null = $properties.PrependChild($line)
    }
    $stream = $entry.Open()
    try { $stream.SetLength(0); $doc.Save($stream) } finally { $stream.Dispose() }
} finally { $archive.Dispose() }

$deck = $app.Presentations.Open($sample, -1, 0, 0)
try {
    $deck.Slides.Item(1).Export((Join-Path $dir 'stacked-outline-1.png'), 'PNG', 1920, 1080)
} finally { $deck.Close() }
Write-Output $sample
