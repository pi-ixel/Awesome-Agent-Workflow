param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$GradientStroke)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app = New-Object -ComObject PowerPoint.Application
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$name = if ($GradientStroke) { 'gradient' } else { 'dash' }
$pptx = Join-Path $dir "$name.pptx"
$doc = $app.Presentations.Add(0)
try {
    $slide = $doc.Slides.Add(1, 12)
    foreach ($i in 0..4) {
        $x = 30 + 181 * $i
        $shape = $slide.Shapes.AddShape(1, $x, 65, 130, 115)
        $shape.Fill.Visible = 0
        $line = $slide.Shapes.AddConnector(1, $x, 266, $x + 130, 266)
        foreach ($object in $shape, $line) {
            $object.Line.ForeColor.RGB = 0x603020
            $object.Line.Weight = 6
        }
    }
    $height = [int][Math]::Round(1280 * $doc.PageSetup.SlideHeight / $doc.PageSetup.SlideWidth)
    $doc.SaveAs($pptx, 24)
} finally { $doc.Close() }

# PowerPoint's object model exposes preset dashes. Add the two custom stops to the actual DrawingML.
$package = [IO.Compression.ZipFile]::Open($pptx, [IO.Compression.ZipArchiveMode]::Update)
try {
    $entry = $package.GetEntry('ppt/slides/slide1.xml')
    $stream = $entry.Open()
    $drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
    $xml = [Xml.XmlDocument]::new()
    try { $xml.Load($stream) } finally { $stream.Dispose() }
    $namespace = [Xml.XmlNamespaceManager]::new($xml.NameTable)
    $namespace.AddNamespace('a', $drawing)
    $outlines = $xml.SelectNodes('//a:ln[a:solidFill]', $namespace)
    if ($outlines.Count -ne 10) { throw '未生成预期的十条描边' }
    $index = 0
    foreach ($outline in $outlines) {
        $existing = $outline.SelectSingleNode('a:prstDash', $namespace)
        if ($existing) { [void]$outline.RemoveChild($existing) }
        $dash = $xml.CreateElement('a', 'custDash', $drawing)
        foreach ($pair in @(@('175000', '65000'), @('310000', '120000'))) {
            $stop = $xml.CreateElement('a', 'ds', $drawing)
            $stop.SetAttribute('d', $pair[0])
            $stop.SetAttribute('sp', $pair[1])
            [void]$dash.AppendChild($stop)
        }
        $color = $outline.SelectSingleNode('a:solidFill', $namespace)
        if ($GradientStroke) {
            $axis = if ($index -eq 8) {
                '<a:path path="circle"><a:fillToRect l="50000" t="15000" r="50000" b="85000"/></a:path>'
            } else {
                '<a:lin ang="0" scaled="1"/>'
            }
            $gradient = $xml.CreateDocumentFragment()
            $gradient.InnerXml = @"
<a:gradFill xmlns:a="$drawing" rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="CF2820"/></a:gs><a:gs pos="100000"><a:srgbClr val="204CD7"/></a:gs></a:gsLst>$axis</a:gradFill>
"@
            [void]$outline.ReplaceChild($gradient, $color)
            $color = $outline.SelectSingleNode('a:gradFill', $namespace)
        }
        [void]$outline.InsertAfter($dash, $color)
        $index++
    }
    $entry.Delete()
    $stream = $package.CreateEntry('ppt/slides/slide1.xml').Open()
    try { $xml.Save($stream) } finally { $stream.Dispose() }
} finally { $package.Dispose() }

$format = 'pptx'
$ref = (New-Item -ItemType Directory -Path (Join-Path $dir $format)).FullName
$sample = Join-Path $dir "$name.$format"
$original = $app.Presentations.Open($sample, -1, 0, 0)
try { $original.Slides.Item(1).Export((Join-Path $ref 'reference-1.png'), 'PNG', 1280, $height) }
finally { $original.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$editMode = if ($GradientStroke) { 'gradient-stroke' } else { 'custom-dash' }
$previewMode = if ($GradientStroke) { 'gradient-stroke-preview' } else { 'dash-preview' }
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $ref $edge $editMode
if ($LASTEXITCODE) { throw "$format 描边编辑验收失败" }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收样本被改写' }
$result = $result | ConvertFrom-Json

$savedRef = (New-Item -ItemType Directory -Path (Join-Path $ref 'saved')).FullName
$edited = Join-Path $result.work (Split-Path -Leaf $sample)
$saved = $app.Presentations.Open($edited, -1, 0, 0)
try {
    $objects = $saved.Slides.Item(1).Shapes
    $count = if ($GradientStroke) { 10 } else { 11 }
    if ($objects.Count -ne $count -or $objects.Item(2).Line.Weight -ne 9) {
        throw 'PowerPoint 未读回预期的对象数和线宽'
    }
    $saved.Slides.Item(1).Export((Join-Path $savedRef 'reference-1.png'), 'PNG', 1280, $height)
} finally { $saved.Close() }
$compare = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $edited $savedRef $edge $previewMode
if ($LASTEXITCODE) { throw "$format 保存后描边对照失败" }
$compare
