param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '复杂文字描边.pptx'
$reference = Join-Path $dir 'reference-1.png'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 720
    $deck.PageSetup.SlideHeight = 405
    $slide = $deck.Slides.Add(1, 12)
    foreach ($i in 0..3) {
        $shape = $slide.Shapes.AddTextbox(1, 50, (25 + 88 * $i), 620, 80)
        $text = $shape.TextFrame2.TextRange
        $text.Text = 'MHHH HILL'
        $text.Font.Name = 'Arial'
        $text.Font.Size = 50
        $text.Font.Fill.ForeColor.RGB = 0xFFFFFF
        $line = $text.Font.Line
        $line.Visible = -1
        $line.ForeColor.RGB = 0xE04000
        $line.Weight = 5
        if ($i -eq 0) { $line.DashStyle = 4 }
        if ($i -eq 1) { $line.Style = 2 }
        if ($i -eq 2) { $line.Style = 4 }
    }
    $wrap = $slide.Shapes.AddShape(5, 450, 55, 125, 155)
    $wrap.Fill.Visible = 0
    $wrap.Line.Visible = 0
    $wrap.Rotation = 45
    $wrap.TextFrame2.WordWrap = -1
    $wrap.TextFrame2.AutoSize = 0
    $text = $wrap.TextFrame2.TextRange
    $text.Text = 'Wrap this dashed text to another row'
    $text.Font.Size = 25
    $text.Font.Fill.ForeColor.RGB = 0xFFFFFF
    $text.Font.Line.Visible = -1
    $text.Font.Line.ForeColor.RGB = 0xC040A0
    $text.Font.Line.Weight = 2
    $text.Font.Line.DashStyle = 4
    $deck.SaveAs($sample, 24)
} finally {
    $deck.Close()
}

# PowerPoint 的对象模型没有设置文字描边渐变的方法，直接写标准 DrawingML 后用 PowerPoint 渲染。
$zip = [IO.Compression.ZipFile]::Open($sample, [IO.Compression.ZipArchiveMode]::Update)
try {
    $part = 'ppt/slides/slide1.xml'
    $entry = $zip.GetEntry($part)
    $reader = [IO.StreamReader]::new($entry.Open())
    try { [xml]$slide = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $namespaces = [Xml.XmlNamespaceManager]::new($slide.NameTable)
    $a = 'http://schemas.openxmlformats.org/drawingml/2006/main'
    $namespaces.AddNamespace('a', $a)
    $namespaces.AddNamespace('p', 'http://schemas.openxmlformats.org/presentationml/2006/main')
    $fill = $slide.SelectSingleNode('//p:sp[4]/p:txBody/a:p/a:r/a:rPr/a:ln/a:solidFill', $namespaces)
    if ($null -eq $fill) { throw '缺少要替换的文字描边填色' }
    $gradient = $slide.CreateDocumentFragment()
    $gradient.InnerXml = "<a:gradFill xmlns:a='$a' rotWithShape='1'><a:gsLst><a:gs pos='0'><a:srgbClr val='E02020'/></a:gs><a:gs pos='100000'><a:srgbClr val='1545D8'/></a:gs></a:gsLst><a:lin ang='0' scaled='0'/></a:gradFill>"
    [void]$fill.ParentNode.ReplaceChild($gradient, $fill)
    $entry.Delete()
    $stream = $zip.CreateEntry($part).Open()
    try { $slide.Save($stream) } finally { $stream.Dispose() }
} finally {
    $zip.Dispose()
}
$deck = $app.Presentations.Open($sample, -1, 0, 0)
try {
    $deck.Slides.Item(1).Export($reference, 'PNG', 960, 540)
} finally {
    $deck.Close()
}
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'rich-complex-outline'
if ($LASTEXITCODE) { throw '浏览器与 CLI 复杂文字描边验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被写入' }
$verified = $result | ConvertFrom-Json
$saved = Join-Path $verified.work (Split-Path -Leaf $sample)
$zip = [IO.Compression.ZipFile]::OpenRead($saved)
try {
    $reader = [IO.StreamReader]::new($zip.GetEntry('ppt/slides/slide1.xml').Open())
    try { [xml]$savedSlide = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $namespaces = [Xml.XmlNamespaceManager]::new($savedSlide.NameTable)
    $namespaces.AddNamespace('a', $a)
    $namespaces.AddNamespace('p', 'http://schemas.openxmlformats.org/presentationml/2006/main')
    $lineGradient = 'p:txBody/a:p/a:r/a:rPr/a:ln/a:gradFill'
    if (!$savedSlide.SelectSingleNode("//p:sp[3]/$lineGradient/a:lin[@ang='1500000']", $namespaces) -or
        !$savedSlide.SelectSingleNode("//p:sp[4]/$lineGradient/a:lin[@ang='2400000']", $namespaces) -or
        !$savedSlide.SelectSingleNode("//p:sp[4]/$lineGradient/a:gsLst/a:gs[@pos='0']/a:srgbClr/a:alpha[@val='75000']", $namespaces)) {
        throw '画布或 CLI 的描边渐变未写入原生 XML'
    }
} finally { $zip.Dispose() }
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    $firstLine = $deck.Slides.Item(1).Shapes.Item(1).TextFrame2.TextRange.Characters(1, 9).Font.Line
    $sourceFirst = $app.Presentations.Open($sample, -1, 0, 0)
    try {
        $before = $sourceFirst.Slides.Item(1).Shapes.Item(1).TextFrame2.TextRange.Characters(1, 9).Font.Line
        if ($firstLine.Style -eq $before.Style -or $firstLine.DashStyle -eq $before.DashStyle -or $firstLine.ForeColor.RGB -ne $before.ForeColor.RGB) {
            throw 'PowerPoint 重开后应采用新的复合线和线型，并保留原颜色'
        }
    } finally {
        $sourceFirst.Close()
    }
    $line = $deck.Slides.Item(1).Shapes.Item(2).TextFrame2.TextRange.Characters(1, 9).Font.Line
    if ($line.Style -ne 2 -or $line.Weight -ne 6) { throw 'PowerPoint 重开后的复合描边不符' }
    $savedPreview = Join-Path $verified.work 'PowerPoint 保存后.png'
    $deck.Slides.Item(1).Export($savedPreview, 'PNG', 960, 540)
} finally {
    $deck.Close()
}
[pscustomobject]@{
    Saved = $saved
    Canvas = $verified.screenshot
    Reference = $reference
    Reopened = $savedPreview
    Actual = $verified.actual
    Expected = $verified.reference
} | ConvertTo-Json -Depth 4 -Compress
