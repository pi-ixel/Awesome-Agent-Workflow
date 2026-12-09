param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    $page=$deck.Slides.Add(1,12)
    foreach($kind in 1,9,7,4){
        $shape=$page.Shapes.AddShape($kind,60+$page.Shapes.Count*130,80,100,100)
        $shape.Fill.ForeColor.RGB=0x367AC3
        $shape.Line.ForeColor.RGB=0x554026
        $shape.Line.Weight=2.25
    }
    $deck.SaveAs((Join-Path $dir '基础图形.pptx'),24)
    $height=[int][Math]::Round(960*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
    $page.Export((Join-Path $dir 'reference-1.png'),'PNG',960,$height)
} finally {$deck.Close()}
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$extension='pptx'
$sample=Join-Path $dir "基础图形.$extension"
$hash=(Get-FileHash -LiteralPath $sample).Hash
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge geometry
if($LASTEXITCODE){throw "$extension 图形编辑验收失败"}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $sample)
$deck=$app.Presentations.Open($edited,-1,0,0)
try {
    $shapes=$deck.Slides.Item(1).Shapes
    if($shapes.Count -ne 6){throw '独立读取时图形数量不对'}
    $kinds=1,9,7,4,7,9
    for($i=1;$i -le $shapes.Count;$i++){
        $shape=$shapes.Item($i)
        if($shape.AutoShapeType -ne $kinds[$i-1]){throw "图形 $i 类型不一致"}
        if($i -le 4){
            if($shape.Fill.ForeColor.RGB -ne 0x367AC3 -or $shape.Line.ForeColor.RGB -ne 0x554026 -or [Math]::Abs($shape.Line.Weight-2.25) -gt 0.01){throw "图形 $i 样式被改写"}
        } elseif($shape.Fill.ForeColor.RGB -ne 0xBD783C -or $shape.Line.ForeColor.RGB -ne 0x835628 -or [Math]::Abs($shape.Line.Weight-1.5) -gt 0.01) {
            throw "新增图形 $i 样式异常"
        }
    }
    if([Math]::Abs($shapes.Item(1).Left-$result.moved*0.75) -gt 0.15){throw 'PowerPoint 读回的拖动位置不一致'}
    if([Math]::Abs($shapes.Item(1).Width-$result.width*0.75) -gt 0.15 -or [Math]::Abs($shapes.Item(1).Height-$result.height*0.75) -gt 0.15){throw 'PowerPoint 读回的缩放尺寸不一致'}
    if([Math]::Abs($shapes.Item(4).Rotation-24) -gt 0.05){throw 'PowerPoint 读回的旋转角度不一致'}
    "$edited 已完成图形对照、画布拖动、CLI 旋转和插入、PowerPoint 原格式重开。"
} finally {$deck.Close()}
