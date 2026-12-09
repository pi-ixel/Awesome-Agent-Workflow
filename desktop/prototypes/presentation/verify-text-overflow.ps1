param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir 'text-overflow.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $shapes = @(
        $slide.Shapes.AddTextbox(1, 55, 60, 125, 38),
        $slide.Shapes.AddShape(33, 360, 60, 160, 48),
        $slide.Shapes.AddShape(33, 660, 60, 160, 48),
        $slide.Shapes.AddTextbox(1, 55, 220, 125, 38),
        $slide.Shapes.AddShape(33, 360, 220, 160, 48),
        $slide.Shapes.AddShape(33, 660, 220, 160, 48)
    )
    $names = @('Textbox', 'Arrow', 'Flipped arrow', 'Wrapped textbox', 'Bottom anchor', 'Grouped arrow')
    for ($i = 0; $i -lt $shapes.Count; $i++) {
        $shape = $shapes[$i]
        $shape.Name = $names[$i]
        $shape.Fill.Visible = -1
        $shape.Fill.ForeColor.RGB = 16119285
        $shape.Line.Visible = 0
        $tf = $shape.TextFrame2
        $tf.AutoSize = 0
        $tf.WordWrap = if ($i -eq 3) { -1 } else { 0 }
        $tf.MarginLeft = $tf.MarginRight = $tf.MarginTop = $tf.MarginBottom = 2
        $tf.VerticalAnchor = @(1,1,1,3,4,1)[$i]
        $tf.TextRange.Text = if ($i -eq 3) {
            "ABC DEF GHI JKL MNO`r123 456 789`rabc def ghi jkl mno"
        } else {
            "ABCDEFGHIJKLMNO`r123456789012345`rabcdefghijklmno`rOPQRSTUVWXYZ"
        }
        $tf.TextRange.Font.Name = 'Arial'
        $tf.TextRange.Font.Size = 17
        $tf.TextRange.Font.Fill.ForeColor.RGB = 0
        $tf.TextRange.ParagraphFormat.Alignment = 1
    }
    $shapes[2].Flip(1)
    $placeholder = $slide.Shapes.AddShape(1, 650, 214, 12, 10)
    $placeholder.Name = 'Invisible'
    $placeholder.Fill.Visible = 0
    $placeholder.Line.Visible = 0
    $group = $slide.Shapes.Range(@('Grouped arrow','Invisible')).Group()
    $group.Rotation = 9
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
$presentation = 'http://schemas.openxmlformats.org/presentationml/2006/main'
$settings = @{
    'Textbox' = @('ellipsis','overflow')
    'Arrow' = @('overflow','clip')
    'Flipped arrow' = @('clip','clip')
    'Wrapped textbox' = @('ellipsis','overflow')
    'Bottom anchor' = @('clip','overflow')
    'Grouped arrow' = @('ellipsis','clip')
}
$archive = [IO.Compression.ZipFile]::Open($sample, [IO.Compression.ZipArchiveMode]::Update)
try {
    $entry = $archive.GetEntry('ppt/slides/slide1.xml')
    $doc = New-Object System.Xml.XmlDocument
    $doc.PreserveWhitespace = $true
    $stream = $entry.Open()
    try { $doc.Load($stream) } finally { $stream.Dispose() }
    foreach ($shape in $doc.GetElementsByTagName('sp', $presentation)) {
        $name = $shape['nvSpPr', $presentation]['cNvPr', $presentation].GetAttribute('name')
        if (!$settings.ContainsKey($name)) { continue }
        $body = $shape['txBody', $presentation]['bodyPr', $drawing]
        $body.SetAttribute('vertOverflow', $settings[$name][0])
        $body.SetAttribute('horzOverflow', $settings[$name][1])
    }
    $stream = $entry.Open()
    try { $stream.SetLength(0); $doc.Save($stream) } finally { $stream.Dispose() }
} finally { $archive.Dispose() }

$deck = $app.Presentations.Open($sample, -1, 0, 0)
try {
    $deck.Slides.Item(1).Export((Join-Path $dir 'text-overflow-1.png'), 'PNG', 1920, 1080)
} finally { $deck.Close() }
Write-Output $sample
