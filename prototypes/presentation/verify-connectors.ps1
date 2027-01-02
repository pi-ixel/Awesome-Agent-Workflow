param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    $page=$deck.Slides.Add(1,12)
    $cases=@(,@(200,120,100,50) + ,@(280,120,380,120) + ,@(500,80,500,180) + ,@(700,80,580,185))
    foreach($points in $cases){
        $line=$page.Shapes.AddConnector(1,$points[0],$points[1],$points[2],$points[3])
        $line.Line.ForeColor.RGB=0x554026
        $line.Line.Weight=2.25
    }
    $deck.SaveAs((Join-Path $dir '直线.pptx'),24)
    $height=[int][Math]::Round(960*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
    $page.Export((Join-Path $dir 'reference-1.png'),'PNG',960,$height)
} finally {$deck.Close()}

$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$extension='pptx'
$sample=Join-Path $dir "直线.$extension"
$hash=(Get-FileHash -LiteralPath $sample).Hash
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge connector
if($LASTEXITCODE){throw "$extension 直线端点验收失败"}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $sample)
$deck=$app.Presentations.Open($edited,-1,0,0)
try {
    $shapes=$deck.Slides.Item(1).Shapes
    if($shapes.Count -ne 6){throw '原格式重开的直线数量不一致'}
    for($i=1;$i -le $shapes.Count;$i++){
        $shape=$shapes.Item($i)
        if($shape.Connector -ne -1 -or $shape.ConnectorFormat.Type -ne 1){throw "第 $i 项不是原生直线"}
        if($i -le 4 -and ($shape.Line.ForeColor.RGB -ne 0x554026 -or [Math]::Abs($shape.Line.Weight-2.25) -gt 0.01)){throw '原描边发生变化'}
    }
    $first=$shapes.Item(1)
    if($first.HorizontalFlip -ne 0 -or $first.VerticalFlip -ne 0){throw '端点交叉后方向不一致'}
    $actual=$first.Left,$first.Top,($first.Left+$first.Width),($first.Top+$first.Height)
    for($i=0;$i -lt 4;$i++){
        if([Math]::Abs($actual[$i]-$result.adjusted[$i]*0.75) -gt 0.15){throw "第一个直线端点不准确：$actual"}
    }
    $second=$shapes.Item(2)
    if($second.VerticalFlip -ne -1 -or $second.Width -ne 0 -or [Math]::Abs($second.Height-75) -gt 0.05){throw 'CLI 修改后没有保留反向垂直线'}
    $last=$shapes.Item(6)
    if($last.Height -ne 0 -or [Math]::Abs($last.Left-457.5) -gt 0.05 -or [Math]::Abs($last.Width-60) -gt 0.05){throw '批量设置位置和尺寸未保存'}
    "$edited 已验证原生直线、交叉拖拽、键盘微调、CLI 修改及原格式重开。"
} finally {$deck.Close()}

$arrowDir=(New-Item -ItemType Directory -Path (Join-Path $dir 'arrows')).FullName
$deck=$app.Presentations.Add(0)
try {
    $page=$deck.Slides.Add(1,12)
    foreach($kind in 2..6){
        $y=45+($kind-2)*55
        $shape=$page.Shapes.AddConnector(1,100,$y,380,$y)
        $line=$shape.Line
        $line.ForeColor.RGB=0x554026
        $line.Weight=3
        $line.BeginArrowheadStyle=$kind
        $line.BeginArrowheadWidth=2
        $line.BeginArrowheadLength=1
        $line.EndArrowheadStyle=$kind
        $line.EndArrowheadWidth=3
        $line.EndArrowheadLength=3
    }
    $deck.SaveAs((Join-Path $arrowDir '箭头.pptx'),24)
    $height=[int][Math]::Round(1280*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
    $page.Export((Join-Path $arrowDir 'reference-1.png'),'PNG',1280,$height)
} finally {$deck.Close()}
$extension='pptx'
$sample=Join-Path $arrowDir "箭头.$extension"
$hash=(Get-FileHash -LiteralPath $sample).Hash
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $arrowDir $edge arrows
if($LASTEXITCODE){throw "$extension 原生箭头验收失败"}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $sample)
$deck=$app.Presentations.Open($edited,-1,0,0)
try {
    $shapes=$deck.Slides.Item(1).Shapes
    if($shapes.Count -ne 6){throw '箭头重开后直线数量不一致'}
    for($i=1;$i -le 6;$i++){
        $shape=$shapes.Item($i)
        $line=$shape.Line
        if($shape.Connector -ne -1 -or ($i -lt 6 -and ($line.ForeColor.RGB -ne 0x554026 -or [Math]::Abs($line.Weight-3) -gt .01))){throw '重开后直线或描边改变'}
        $actual=@($line.BeginArrowheadStyle,$line.BeginArrowheadWidth,$line.BeginArrowheadLength,$line.EndArrowheadStyle,$line.EndArrowheadWidth,$line.EndArrowheadLength)
        $expected=switch($i){
            1 { @(6,1,1,3,1,2) }
            6 { @(5,1,3,4,2,2) }
            default { @(($i+1),2,1,($i+1),3,3) }
        }
        if(($actual -join ',') -ne ($expected -join ',')){throw "第 $i 条直线箭头不一致 $actual"}
    }
    "$edited 已验证双端的样式、宽度和长度，以及画布、CLI、撤销、重做和只在保存时写入。"
    (Join-Path $result.work '箭头与 PowerPoint 对照.png')
} finally {$deck.Close()}
