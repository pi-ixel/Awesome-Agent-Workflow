param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$TileRotation,[switch]$DiagonalTile,[switch]$CircularClip)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app=New-Object -ComObject PowerPoint.Application
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$drawing='http://schemas.openxmlformats.org/drawingml/2006/main'
$presentation='http://schemas.openxmlformats.org/presentationml/2006/main'
$plans=@(
    @{shape='rect';path='circle';insets=@(50000,50000,50000,50000)},
    @{shape='rect';path='rect';insets=@(10000,20000,50000,60000)},
    @{shape='triangle';path='shape';insets=@(50000,50000,50000,50000)},
    @{shape='ellipse';path='circle';insets=@(50000,50000,50000,50000)}
)
if($CircularClip){$DiagonalTile=$true}
if($DiagonalTile){$TileRotation=$true}
if($TileRotation){
    $plans=@(
        @{shape='rect';path='rect';insets=@(30000,40000,70000,60000);tile=@(10000,15000,40000,35000);flip='x';rotation=90;rotates=0},
        @{shape='rect';path='circle';insets=@(30000,40000,70000,60000);tile=@(25000,0,25000,0);flip='y';rotation=0;rotates=1},
        @{shape='rect';path='shape';insets=@(30000,32000,50000,48000);tile=@(10000,15000,40000,35000);flip='xy';rotation=32;rotates=0},
        @{shape='ellipse';path='circle';insets=@(30000,32000,50000,48000);tile=@(0,0,0,0);flip='none';rotation=40;rotates=0;shapeFlip=1}
    )
}
if($DiagonalTile){
    $plans[0].rotation=32
    $plans[1].rotation=32
    $plans[1].rotates=0
}
if($CircularClip){
    $plans[1].tile=@(10000,15000,40000,35000)
    $plans[1].width=250
    $plans[1].height=105
}
$format='pptx'
$ref=(New-Item -ItemType Directory -Path (Join-Path $dir $format)).FullName
$plan=$plans
$pptx=Join-Path $ref '路径渐变.pptx'
$doc=$app.Presentations.Add(0)
try {
    $slide=$doc.Slides.Add(1,12)
    for($i=0;$i -lt $plan.Count;$i++){
        $width=if($plan[$i].width){$plan[$i].width}else{230}
        $height=if($plan[$i].height){$plan[$i].height}else{125}
        $shape=$slide.Shapes.AddShape(1,68+385*($i%2),65+210*[Math]::Floor($i/2),$width,$height)
        $shape.Line.Visible=0
        $shape.Fill.TwoColorGradient(1,1)
        $shape.Fill.GradientStops.Item(1).Color.RGB=0x4433ee
        $shape.Fill.GradientStops.Item(2).Color.RGB=0xdd6611
        if($i -eq 0){$shape.Fill.GradientStops.Insert(0x22a335,0.62,0.24)|Out-Null}
    }
    $doc.SaveAs($pptx,24)
    $height=[int][Math]::Round(1280*$doc.PageSetup.SlideHeight/$doc.PageSetup.SlideWidth)
} finally {$doc.Close()}
$zip=[IO.Compression.ZipFile]::Open($pptx,[IO.Compression.ZipArchiveMode]::Update)
try {
    $part='ppt/slides/slide1.xml'
    $entry=$zip.GetEntry($part)
    $reader=[IO.StreamReader]::new($entry.Open())
    try {[xml]$xml=$reader.ReadToEnd()}finally{$reader.Dispose()}
    $names=[Xml.XmlNamespaceManager]::new($xml.NameTable)
    $names.AddNamespace('a',$drawing)
    $names.AddNamespace('p',$presentation)
    $shapes=$xml.SelectNodes('//p:sp/p:spPr',$names)
    for($i=0;$i -lt $plan.Count;$i++){
        $props=$shapes.Item($i)
        $props.SelectSingleNode('a:prstGeom',$names).SetAttribute('prst',$plan[$i].shape)
        $fill=$props.SelectSingleNode('a:gradFill',$names)
        $path=$xml.CreateElement('a','path',$drawing)
        $path.SetAttribute('path',$plan[$i].path)
        $focus=$xml.CreateElement('a','fillToRect',$drawing)
        $keys=@('l','t','r','b')
        for($j=0;$j -lt 4;$j++){$focus.SetAttribute($keys[$j],[string]$plan[$i].insets[$j])}
        $path.AppendChild($focus)|Out-Null
        $fill.ReplaceChild($path,$fill.SelectSingleNode('a:lin',$names))|Out-Null
        if($TileRotation){
            $fill.SetAttribute('flip',$plan[$i].flip)
            $fill.SetAttribute('rotWithShape',[string]$plan[$i].rotates)
            $xfrm=$props.SelectSingleNode('a:xfrm',$names)
            $xfrm.SetAttribute('rot',[string]($plan[$i].rotation*60000))
            if($plan[$i].shapeFlip){$xfrm.SetAttribute('flipH','1')}
            $tile=$fill.SelectSingleNode('a:tileRect',$names)
            if(!$tile){
                $tile=$xml.CreateElement('a','tileRect',$drawing)
                $fill.AppendChild($tile)|Out-Null
            }
            for($j=0;$j -lt 4;$j++){$tile.SetAttribute($keys[$j],[string]$plan[$i].tile[$j])}
        }
    }
    $entry.Delete()
    $writer=[IO.StreamWriter]::new($zip.CreateEntry($part).Open(),[Text.UTF8Encoding]::new($false))
    try {$xml.Save($writer)}finally{$writer.Dispose()}
} finally {$zip.Dispose()}
$sample=$pptx
$original=$app.Presentations.Open($sample,-1,0,0)
try {$original.Slides.Item(1).Export((Join-Path $ref 'reference-1.png'),'PNG',1280,$height)}
finally {$original.Close()}
$hash=(Get-FileHash -LiteralPath $sample).Hash
$mode=if($TileRotation){'path-gradient-tile'}else{'path-gradient'}
$scope=if($CircularClip){'circular-clip'}elseif($DiagonalTile){'diagonal'}else{'standard'}
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $ref $edge $mode $scope
if($LASTEXITCODE){throw "$format 路径渐变验收失败"}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $sample)
$savedRef=(New-Item -ItemType Directory -Path (Join-Path $ref 'saved')).FullName
$doc=$app.Presentations.Open($edited,-1,0,0)
try {
    $shapes=$doc.Slides.Item(1).Shapes
    $expectedCount=$plan.Count+[int](!$TileRotation)
    if($shapes.Count -ne $expectedCount){throw 'PowerPoint 重开后的形状数量变化'}
    foreach($i in 1..$shapes.Count){if($shapes.Item($i).Fill.Type -ne 3){throw '路径填充在保存后不再是原生渐变'}}
    if(!$TileRotation){
        $ellipse=$shapes.Item($shapes.Count)
        if($ellipse.AutoShapeType -ne 9 -or $ellipse.Fill.GradientStops.Item(1).Color.RGB -ne 0x945536){throw '新建椭圆或其路径渐变未写回'}
    }else{
        foreach($i in 1..$plan.Count){
            if([Math]::Abs($shapes.Item($i).Rotation-$plan[$i-1].rotation) -gt 0.01){throw '渐变设置改变了原形状角度'}
        }
    }
    $doc.Slides.Item(1).Export((Join-Path $savedRef 'reference-1.png'),'PNG',1280,$height)
    "$format 路径渐变采样最大偏差 $($result.delta)，已通过 PowerPoint 重开。"
    if($CircularClip){"斜角圆形内部采样 $($result.circularSamples) 点，裁切差异 $($result.circularMismatches) 点。"}
    elseif($DiagonalTile){"斜角矩形采样最大偏差 $($result.rectangleDelta)，PowerPoint 未填充 $($result.uncoveredInReference) 个内部采样点。"}
    (Join-Path $result.work '路径渐变与 PowerPoint 对照.png')
} finally {$doc.Close()}
$savedMode=if($TileRotation){'gradient-colors-tiled'}else{'gradient-colors'}
$saved=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $edited $savedRef $edge $savedMode $scope
if($LASTEXITCODE){throw "$format 保存后路径渐变对照失败"}
$saved=$saved|ConvertFrom-Json
"$format 保存后采样最大偏差 $($saved.delta)。"
if($CircularClip){"保存后斜角圆形内部采样 $($saved.circularSamples) 点，裁切差异 $($saved.circularMismatches) 点。"}
elseif($DiagonalTile){"保存后斜角矩形采样最大偏差 $($saved.rectangleDelta)，PowerPoint 未填充 $($saved.uncoveredInReference) 个内部采样点。"}
(Join-Path $saved.work '保存后与 PowerPoint 对照.png')
