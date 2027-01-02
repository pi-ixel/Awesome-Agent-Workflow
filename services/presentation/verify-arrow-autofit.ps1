param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir 'AutoFit.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    foreach ($i in 0..2) {
        $arrow = $slide.Shapes.AddShape(33, (55 + $i * 290), 110, 260, 200)
        $arrow.Fill.ForeColor.RGB = 0xE1C999
        $arrow.Line.Visible = 0
        $body = $arrow.TextFrame2
        $body.AutoSize = 0
        $body.VerticalAnchor = 1
        $body.TextRange.Text = "Review`rReady"
        $body.TextRange.Font.Name = 'Arial'
        $body.TextRange.Font.Size = 24
        $body.TextRange.Font.Fill.ForeColor.RGB = 0x161616
        $body.TextRange.ParagraphFormat.Alignment = 1
    }
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }

$zip = [IO.Compression.ZipFile]::Open($sample, 'Update')
try {
    $entry = $zip.GetEntry('ppt/slides/slide1.xml')
    $reader = [IO.StreamReader]::new($entry.Open())
    try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
    $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
    $ns.AddNamespace('a', $drawing)
    $bodies = $xml.SelectNodes('//a:bodyPr',$ns)
    foreach ($i in 0..1) {
        $body = $bodies.Item($i)
        $fit = $xml.CreateElement('a','normAutofit',$drawing)
        $fit.SetAttribute('fontScale', @('65%','65000')[$i])
        $fit.SetAttribute('lnSpcReduction', '15000')
        $prior = $body.SelectSingleNode('a:noAutofit | a:normAutofit | a:spAutoFit',$ns)
        if ($prior) { [void]$body.ReplaceChild($fit, $prior) }
        else { [void]$body.PrependChild($fit) }
    }
    foreach ($paragraph in $bodies.Item(1).ParentNode.SelectNodes('a:p',$ns)) {
        $props = $paragraph.SelectSingleNode('a:pPr',$ns)
        if (!$props) { $props = $paragraph.PrependChild($xml.CreateElement('a','pPr',$drawing)) }
        $spacing = $xml.CreateElement('a','lnSpc',$drawing)
        $points = $spacing.AppendChild($xml.CreateElement('a','spcPts',$drawing))
        $points.SetAttribute('val','2300')
        [void]$props.PrependChild($spacing)
    }
    $entry.Delete()
    $stream = $zip.CreateEntry('ppt/slides/slide1.xml').Open()
    try { $xml.Save($stream) } finally { $stream.Dispose() }
} finally { $zip.Dispose() }

$deck = $app.Presentations.Open($sample,-1,0,0)
try { $deck.Slides.Item(1).Export((Join-Path $dir 'reference-1.png'),'PNG',1440,810) }
finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge arrow-text-autofit
if ($LASTEXITCODE) { throw '箭头文字自动缩放对照失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被改写' }
$saved = ($result | ConvertFrom-Json).saved
$zip = [IO.Compression.ZipFile]::OpenRead($saved)
try {
    $reader = [IO.StreamReader]::new($zip.GetEntry('ppt/slides/slide1.xml').Open())
    try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
    $ns.AddNamespace('a', $drawing)
    $fit = $xml.SelectSingleNode('//a:bodyPr/a:normAutofit',$ns)
    $runs = $fit.ParentNode.ParentNode.SelectNodes('a:p/a:r/a:rPr',$ns)
    $savedScale = [int]$fit.fontScale
    $secondFit = $xml.SelectNodes('//a:bodyPr/a:normAutofit',$ns).Item(1)
    if ($savedScale -le 1000 -or $savedScale -ge 60000 -or $fit.lnSpcReduction -ne '15000' -or
        $secondFit.fontScale -ne '65000' -or
        $runs.Count -ne 2 -or @($runs | Where-Object sz -ne '2400').Count) {
        throw "动态比例、未编辑对象或原始字号的写回不符 ($savedScale)"
    }
} finally { $zip.Dispose() }
$deck = $app.Presentations.Open($saved,-1,0,0)
try {
    $body = $deck.Slides.Item(1).Shapes.Item(1).TextFrame2
    if ($body.AutoSize -ne 2 -or $body.TextRange.Text -ne "Review`rDone") {
        throw 'PowerPoint 重开丢失文字或自动适配模式'
    }
    $deck.Slides.Item(1).Export((Join-Path $dir 'reference-1.png'),'PNG',1440,810)
} finally { $deck.Close() }
$comparison = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $saved $dir $edge arrow-text-autofit-reopen
if ($LASTEXITCODE) { throw '动态适配写回后的 PowerPoint 视觉对照失败' }
[pscustomobject]@{
    Saved = $saved
    SavedScale = $savedScale
    Original = $result | ConvertFrom-Json
    Reopened = $comparison | ConvertFrom-Json
} | ConvertTo-Json -Depth 5 -Compress
