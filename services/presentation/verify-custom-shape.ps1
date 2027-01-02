param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$Authoring, [switch]$Nodes)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir 'freeform-source.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 720
    $deck.PageSetup.SlideHeight = 405
    $slide = $deck.Slides.Add(1,12)
    $builder = $slide.Shapes.BuildFreeform(1,100,120)
    $builder.AddNodes(0,1,130,220)
    $builder.AddNodes(1,1,196,300,300,230,352,130)
    $builder.AddNodes(0,1,100,120)
    $shape = $builder.ConvertToShape()
    $shape.Name = 'Closed freeform'
    $shape.Fill.ForeColor.RGB = 0xBC7540
    $shape.Line.ForeColor.RGB = 0x493022
    $shape.Line.Weight = 2
    $shape.TextFrame.TextRange.Text = 'Freeform text'
    $builder = $slide.Shapes.BuildFreeform(1,420,140)
    $builder.AddNodes(1,1,500,60,550,275,645,198)
    $shape = $builder.ConvertToShape()
    $shape.Name = 'Open curve'
    $shape.Fill.Visible = 0
    $shape.Line.ForeColor.RGB = 0x884422
    $shape.Line.Weight = 4
    $slide = $deck.Slides.Add(2,12)
    $shape = $slide.Shapes.AddShape(1,140,120,270,180)
    $shape.Name = 'Guided curve'
    $shape.Fill.ForeColor.RGB = 0x8A5090
    $shape.Line.ForeColor.RGB = 0x492348
    $shape.Line.Weight = 3
    $deck.SaveAs($source,24)
} finally { $deck.Close() }

$custom = @"
<a:custGeom>
  <a:avLst><a:gd name="ratio" fmla="val 5"/></a:avLst>
  <a:gdLst>
    <a:gd name="middle" fmla="*/ w 1 2"/>
    <a:gd name="rx" fmla="*/ w 1 ratio"/>
    <a:gd name="ry" fmla="*/ h 1 ratio"/>
    <a:gd name="ax" fmla="+- w 0 rx"/>
    <a:gd name="ay" fmla="+- h 0 ry"/>
    <a:gd name="arcStart" fmla="val 16200000"/>
  </a:gdLst>
  <a:cxnLst><a:cxn ang="0"><a:pos x="r" y="vc"/></a:cxn></a:cxnLst>
  <a:rect l="l" t="t" r="r" b="b"/>
  <a:pathLst><a:path>
    <a:moveTo><a:pt x="rx" y="0"/></a:moveTo>
    <a:lnTo><a:pt x="ax" y="0"/></a:lnTo>
    <a:arcTo wR="rx" hR="ry" stAng="arcStart" swAng="5400000"/>
    <a:quadBezTo><a:pt x="r" y="b"/><a:pt x="middle" y="b"/></a:quadBezTo>
    <a:lnTo><a:pt x="0" y="ay"/></a:lnTo>
    <a:close/>
  </a:path></a:pathLst>
</a:custGeom>
"@
$package = [IO.Compression.ZipFile]::Open($source, [IO.Compression.ZipArchiveMode]::Update)
try {
    $entry = $package.GetEntry('ppt/slides/slide2.xml')
    $reader = [IO.StreamReader]::new($entry.Open())
    try { $xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $xml = $xml -replace '<a:prstGeom[^>]*prst="rect"[^>]*>.*?</a:prstGeom>', $custom
    if (!$xml.Contains($custom)) { throw '未安装自定义路径样本' }
    $entry.Delete()
    $writer = [IO.StreamWriter]::new($package.CreateEntry('ppt/slides/slide2.xml').Open())
    try { $writer.Write($xml) } finally { $writer.Dispose() }
} finally { $package.Dispose() }

$hash = (Get-FileHash -LiteralPath $source).Hash
$deck = $app.Presentations.Open($source,-1,0,0)
try {
    foreach($index in 1..2) {
        $deck.Slides.Item($index).Export((Join-Path $dir "reference-$index.png"),'PNG',960,540)
    }
} finally { $deck.Close() }

$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$mode = if ($Authoring) { 'freeform-authoring' } elseif ($Nodes) { 'custom-node-editing' } else { 'custom-shape' }
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
if ($LASTEXITCODE) { throw '自定义形状回归失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件被写入' }
$saved = ($result | ConvertFrom-Json).saved
$deck = $app.Presentations.Open($saved,-1,0,0)
try {
    if ($Authoring) {
        $shapes = $deck.Slides.Item(1).Shapes
        if ($shapes.Count -ne 7 -or (3..7 | Where-Object { $shapes.Item($_).Type -ne 5 }) -or
            $shapes.Item(3).Fill.Visible -ne -1 -or $shapes.Item(4).Fill.Visible -ne 0 -or
            $shapes.Item(5).Fill.Visible -ne 0 -or $shapes.Item(6).Fill.Visible -ne -1) {
            throw 'PowerPoint 重开后新增的自由轮廓不符'
        }
        $result
        return
    }
    if ($Nodes) {
        if ($deck.Slides.Item(1).Shapes.Item('Open curve').Type -ne 5 -or
            $deck.Slides.Item(2).Shapes.Item('Guided curve').Type -ne 5) {
            throw 'PowerPoint 重开后编辑过的自由轮廓丢失'
        }
        $result
        return
    }
    $item = $deck.Slides.Item(1).Shapes.Item('Closed freeform')
    if ($item.Type -ne 5 -or [Math]::Abs($item.Left - 120) -gt 0.1 -or
        $item.TextFrame.TextRange.Text -ne 'Saved freeform text' -or
        $item.Fill.ForeColor.RGB -ne 0x5544AA) {
        throw 'PowerPoint 重开后的自定义形状位置、文字或填充不符'
    }
    if ($deck.Slides.Item(2).Shapes.Item('Guided curve').Type -ne 5) {
        throw '二次曲线和圆弧所在形状丢失'
    }
} finally { $deck.Close() }
$result
