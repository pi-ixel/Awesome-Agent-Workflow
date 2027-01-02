param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$Dashed)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app = New-Object -ComObject PowerPoint.Application
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$sample = Join-Path $dir '内侧描边拐角.pptx'
$plans = @(
    @{shape='rect'; style='dbl'; align='in'},
    @{shape='rect'; style='thinThick'; align='in'},
    @{shape='rect'; style='thickThin'; align='in'},
    @{shape='rect'; style='tri'; align='in'; alpha='65000'},
    @{shape='triangle'; style='dbl'; align='in'},
    @{shape='rtTriangle'; style='tri'; align='in'},
    @{shape='rightArrow'; style='tri'; align='in'},
    @{shape='rect'; style='dbl'; align='ctr'}
)
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $page = $deck.Slides.Add(1,12)
    for ($i=0; $i -lt $plans.Count; $i++) {
        $x = 33 + 228 * ($i % 4)
        $y = 58 + 237 * [Math]::Floor($i / 4)
        $shape = $page.Shapes.AddShape(1,$x,$y,200,151)
        $shape.Fill.ForeColor.RGB = 0xECE8F2
        $shape.Line.ForeColor.RGB = 0x603020
        $shape.Line.Weight = if ($Dashed) { 16 } else { 28 }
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
    $objects = $xml.SelectNodes('//p:sp/p:spPr',$ns)
    if ($objects.Count -ne $plans.Count) { throw '形状数量不匹配' }
    for ($i=0; $i -lt $objects.Count; $i++) {
        $plan = $plans[$i]
        $props = $objects.Item($i)
        $props.SelectSingleNode('a:prstGeom',$ns).SetAttribute('prst',$plan.shape)
        $outline = $props.SelectSingleNode('a:ln',$ns)
        $outline.SetAttribute('cmpd',$plan.style)
        $outline.SetAttribute('algn',$plan.align)
        foreach ($join in $outline.SelectNodes('a:round|a:miter|a:bevel',$ns)) { [void]$outline.RemoveChild($join) }
        if ($Dashed) {
            $caps = @('flat','rnd','sq','rnd')
            $outline.SetAttribute('cap',$caps[$i % $caps.Count])
            foreach ($dash in $outline.SelectNodes('a:prstDash|a:custDash',$ns)) { [void]$outline.RemoveChild($dash) }
            $dash = $xml.CreateElement('a','prstDash',$drawing)
            $dash.SetAttribute('val','dash')
            [void]$outline.AppendChild($dash)
        }
        [void]$outline.AppendChild($xml.CreateElement('a','bevel',$drawing))
        if ($plan.alpha) {
            $alpha = $xml.CreateElement('a','alpha',$drawing)
            $alpha.SetAttribute('val',$plan.alpha)
            [void]$outline.SelectSingleNode('a:solidFill/a:srgbClr',$ns).AppendChild($alpha)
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
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'inset-joins'
if ($LASTEXITCODE) { throw '内侧复合描边验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $sourceHash) { throw '验收样本被改写' }
$data = $result | ConvertFrom-Json
$edited = Join-Path $data.work (Split-Path -Leaf $sample)
$savedRef = (New-Item -ItemType Directory -Path (Join-Path $dir 'saved')).FullName
$saved = $app.Presentations.Open($edited,-1,0,0)
try {
    $objects = $saved.Slides.Item(1).Shapes
    if ($objects.Count -ne $plans.Count -or $objects.Item(1).Line.Style -ne 5) { throw 'PowerPoint 未读回三线描边' }
    $saved.Slides.Item(1).Export((Join-Path $savedRef 'reference-1.png'),'PNG',1920,1080)
} finally { $saved.Close() }
$savedResult = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $edited $savedRef $edge 'inset-joins-preview'
if ($LASTEXITCODE) { throw '保存后拐角对照失败' }
$result
$savedResult
