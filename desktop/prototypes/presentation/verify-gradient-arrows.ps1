param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app = New-Object -ComObject PowerPoint.Application
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$sample = Join-Path $dir '渐变箭头.pptx'
$plans = @(
    @{type=1; bounds=@(95,85,415,85); head='triangle'; tail='arrow'; tailLength='lg'; angle=0},
    @{type=1; bounds=@(550,95,865,95); head='diamond'; headWidth='lg'; headLength='sm'; tail='oval'; tailLength='lg'; angle=0; flip=1},
    @{type=1; bounds=@(95,245,415,245); head='stealth'; headWidth='lg'; headLength='sm'; tail='triangle'; angle=90; rotation=14; fixed=$true; dashed=$true},
    @{type=2; bounds=@(565,185,865,290); head='oval'; tail='triangle'; angle=0; compound=$true},
    @{type=1; bounds=@(95,408,415,408); head='triangle'; headLength='sm'; tail='oval'; radial=$true},
    @{type=3; bounds=@(565,365,865,470); head='diamond'; tail='stealth'; angle=45}
)
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $page = $deck.Slides.Add(1,12)
    foreach ($plan in $plans) {
        $x,$y,$x2,$y2 = $plan.bounds
        $line = $page.Shapes.AddConnector($plan.type,$x,$y,$x2,$y2)
        $line.Line.Weight = 14
        $line.Line.ForeColor.RGB = 0x733041
    }
    $deck.SaveAs($sample,24)
} finally { $deck.Close() }

$archive = [IO.Compression.ZipFile]::Open($sample,[IO.Compression.ZipArchiveMode]::Update)
try {
    $name = 'ppt/slides/slide1.xml'
    $entry = $archive.GetEntry($name)
    $reader = [IO.StreamReader]::new($entry.Open())
    try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
    $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
    $ns.AddNamespace('a',$drawing)
    $ns.AddNamespace('p','http://schemas.openxmlformats.org/presentationml/2006/main')
    $objects = $xml.SelectNodes('//p:cxnSp/p:spPr',$ns)
    if ($objects.Count -ne $plans.Count) { throw '连线数量不匹配' }
    for ($i=0; $i -lt $objects.Count; $i++) {
        $plan = $plans[$i]
        $props = $objects.Item($i)
        $frame = $props.SelectSingleNode('a:xfrm',$ns)
        if ($plan.rotation) { $frame.SetAttribute('rot',[string]($plan.rotation*60000)) }
        if ($plan.flip) { $frame.SetAttribute('flipH','1') }
        $outline = $props.SelectSingleNode('a:ln',$ns)
        foreach ($element in $outline.SelectNodes('a:headEnd|a:tailEnd',$ns)) { [void]$outline.RemoveChild($element) }
        $fill = $xml.CreateDocumentFragment()
        $axis = if ($plan.radial) {
            '<a:path path="circle"><a:fillToRect l="38000" t="45000" r="62000" b="55000"/></a:path>'
        } else {
            '<a:lin ang="' + ($plan.angle * 60000) + '" scaled="0"/>'
        }
        $rotates = [int](!$plan.fixed)
        $fill.InnerXml = @"
<a:gradFill xmlns:a="$drawing" rotWithShape="$rotates"><a:gsLst><a:gs pos="0"><a:srgbClr val="DE3935"/></a:gs><a:gs pos="45000"><a:srgbClr val="2AAA5A"/></a:gs><a:gs pos="100000"><a:srgbClr val="2D4BCC"/></a:gs></a:gsLst>$axis</a:gradFill>
"@
        [void]$outline.ReplaceChild($fill,$outline.SelectSingleNode('a:solidFill',$ns))
        if ($plan.compound) { $outline.SetAttribute('cmpd','dbl') }
        if ($plan.dashed) {
            $preset = $outline.SelectSingleNode('a:prstDash',$ns)
            if (!$preset) {
                $preset = $xml.CreateElement('a','prstDash',$drawing)
                [void]$outline.InsertAfter($preset,$outline.SelectSingleNode('a:gradFill',$ns))
            }
            $preset.SetAttribute('val','dash')
        }
        foreach ($end in @('head','tail')) {
            $element = $xml.CreateElement('a',$end + 'End',$drawing)
            $width = if ($plan[$end+'Width']) { $plan[$end+'Width'] } else { 'med' }
            $length = if ($plan[$end+'Length']) { $plan[$end+'Length'] } else { 'med' }
            $element.SetAttribute('type',$plan[$end])
            $element.SetAttribute('w',$width)
            $element.SetAttribute('len',$length)
            [void]$outline.AppendChild($element)
        }
    }
    $entry.Delete()
    $writer = [IO.StreamWriter]::new($archive.CreateEntry($name).Open(),[Text.UTF8Encoding]::new($false))
    try { $xml.Save($writer) } finally { $writer.Dispose() }
} finally { $archive.Dispose() }

$sourceHash = (Get-FileHash -LiteralPath $sample).Hash
$original = $app.Presentations.Open($sample,-1,0,0)
try { $original.Slides.Item(1).Export((Join-Path $dir 'reference-1.png'),'PNG',1920,1080) }
finally { $original.Close() }
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'gradient-arrow'
if ($LASTEXITCODE) { throw '渐变箭头验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $sourceHash) { throw '原件被改写' }
$data = $result | ConvertFrom-Json
$edited = Join-Path $data.work (Split-Path -Leaf $sample)
$savedRef = (New-Item -ItemType Directory -Path (Join-Path $dir 'saved')).FullName
$saved = $app.Presentations.Open($edited,-1,0,0)
try {
    $lines = $saved.Slides.Item(1).Shapes
    if ($lines.Count -ne $plans.Count -or $lines.Item(1).Line.BeginArrowheadWidth -ne 3) { throw 'PowerPoint 未读回箭头宽度' }
    $saved.Slides.Item(1).Export((Join-Path $savedRef 'reference-1.png'),'PNG',1920,1080)
} finally { $saved.Close() }
$savedResult = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $edited $savedRef $edge 'gradient-arrow-preview'
if ($LASTEXITCODE) { throw '保存后渐变箭头对照失败' }
$result
$savedResult
