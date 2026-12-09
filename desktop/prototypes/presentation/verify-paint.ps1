param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$Pattern)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app=New-Object -ComObject PowerPoint.Application
if($Pattern){
    $source=Join-Path $dir '形状图案.pptx'
    $deck=$app.Presentations.Add(0)
    try {
        $slide=$deck.Slides.Add(1,12)
        $shape=$slide.Shapes.AddShape(1,72,64,260,180)
        $shape.Fill.Patterned(7)
        $shape.Fill.ForeColor.RGB=0x1177AA
        $shape.Fill.BackColor.RGB=0x775522
        $shape.Line.ForeColor.RGB=0x63A950
        $deck.SaveAs($source,24)
    } finally {$deck.Close()}
    $hash=(Get-FileHash -LiteralPath $source).Hash
    $edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
    $report=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge shape-pattern
    if($LASTEXITCODE){throw '形状图案验收失败'}
    if((Get-FileHash -LiteralPath $source).Hash -ne $hash){throw '验收样本被改写'}
    $state=$report|ConvertFrom-Json
    $deck=$app.Presentations.Open($state.saved,-1,0,0)
    try {
        $shape=$deck.Slides.Item(1).Shapes.Item(1)
        if($shape.Fill.Type -ne 2 -or $shape.Fill.Pattern -ne 7 -or
           $shape.Fill.ForeColor.RGB -ne 0x3466D2 -or $shape.Fill.BackColor.RGB -ne 0xAA6622 -or
           $shape.Line.ForeColor.RGB -ne 0x63A950){throw '图案颜色或描边保存重开不符'}
        $inserted=$deck.Slides.Item(1).Shapes.Item(2)
        if($inserted.Fill.Type -ne 2 -or $inserted.Fill.Pattern -ne 7 -or
           $inserted.Fill.ForeColor.RGB -ne 0x664422 -or $inserted.Fill.BackColor.RGB -ne 0x77BBDD){
            throw '新建形状的图案保存重开不符'
        }
    } finally {$deck.Close()}
    $report
    return
}
$deck=$app.Presentations.Add(0)
try {
    $page=$deck.Slides.Add(1,12)
    foreach($i in 0..7){
        $shape=$page.Shapes.AddShape(1,70+210*($i%4),60+160*[Math]::Floor($i/4),145,100)
        $shape.Fill.ForeColor.RGB=0x63A950
        $shape.Fill.Transparency=0.35
        $shape.Line.ForeColor.RGB=0x9F4030
        $shape.Line.Transparency=0.25
        $shape.Line.Weight=3.5
        $shape.Line.DashStyle=$i+1
    }
    $line=$page.Shapes.AddConnector(1,70,390,350,440)
    $line.Line.ForeColor.RGB=0x9F4030
    $line.Line.Weight=3.5
    $deck.SaveAs((Join-Path $dir '样式.pptx'),24)
    $height=[int][Math]::Round(1280*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
    $page.Export((Join-Path $dir 'reference-1.png'),'PNG',1280,$height)
} finally {$deck.Close()}

$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$extension='pptx'
$sample=Join-Path $dir "样式.$extension"
$hash=(Get-FileHash -LiteralPath $sample).Hash
$references=$dir
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $references $edge paint
if($LASTEXITCODE){throw "$extension 图形样式验收失败"}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $sample)
$doc=$app.Presentations.Open($edited,-1,0,0)
try {
    $shapes=$doc.Slides.Item(1).Shapes
    $shape=$shapes.Item(1)
    if($shape.Fill.ForeColor.RGB -ne 0x2661D2 -or [Math]::Abs($shape.Fill.Transparency-0.5) -gt 0.006){throw '填充颜色或透明度不匹配'}
    if($shape.Line.ForeColor.RGB -ne 0xA13A63 -or [Math]::Abs($shape.Line.Transparency-0.6) -gt 0.006 -or [Math]::Abs($shape.Line.Weight-5) -gt 0.01 -or $shape.Line.DashStyle -ne 8){throw '描边颜色、透明度、宽度或线型不匹配'}
    $hidden=$shapes.Item(2)
    if($hidden.Fill.Visible -ne 0 -or $hidden.Line.Visible -ne 0){throw '无填充或无描边未保存'}
    foreach($i in 3..8){
        $unchanged=$shapes.Item($i)
        if($unchanged.Line.DashStyle -ne $i -or $unchanged.Fill.ForeColor.RGB -ne 0x63A950){throw "第 $i 个未修改图形的样式改变"}
    }
    $line=$shapes.Item(9)
    if($line.Connector -ne -1 -or [Math]::Abs($line.Line.Weight-4) -gt 0.01 -or $line.Line.DashStyle -ne 4 -or $line.Line.EndArrowheadStyle -ne 2){throw '连线的描边或箭头没有保留'}
    "$edited 已验证填充、描边、隐藏状态、箭头和未编辑图形。"
    (Join-Path $result.work '图形格式与 PowerPoint 对照.png')
    (Join-Path $result.work '图形格式编辑.png')
} finally {$doc.Close()}
