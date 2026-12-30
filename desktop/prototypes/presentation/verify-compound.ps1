param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app=New-Object -ComObject PowerPoint.Application
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$doc=$app.Presentations.Add(0)
try {
    $slide=$doc.Slides.Add(1,12)
    foreach($i in 0..4){
        $x=30+181*$i
        $shape=$slide.Shapes.AddShape(1,$x,65,130,115)
        $shape.Fill.Visible=0
        $line=$slide.Shapes.AddConnector(1,$x,266,$x+130,266)
        foreach($object in $shape,$line){
            $object.Line.ForeColor.RGB=0x603020
            $object.Line.Style=$i+1
            $object.Line.Weight=24
        }
    }
    $elbow=$slide.Shapes.AddConnector(2,60,345,350,465)
    $curve=$slide.Shapes.AddConnector(3,550,345,860,465)
    foreach($line in $elbow,$curve){
        $line.Line.ForeColor.RGB=0x603020
        $line.Line.Style=2
        $line.Line.Weight=16
    }
    $height=[int][Math]::Round(1280*$doc.PageSetup.SlideHeight/$doc.PageSetup.SlideWidth)
    $doc.SaveAs((Join-Path $dir '复合描边.pptx'),24)
} finally {$doc.Close()}
$format='pptx'
$ref=(New-Item -ItemType Directory -Path (Join-Path $dir $format)).FullName
$sample=Join-Path $dir "复合描边.$format"
$original=$app.Presentations.Open($sample,-1,0,0)
try {$original.Slides.Item(1).Export((Join-Path $ref 'reference-1.png'),'PNG',1280,$height)}
finally {$original.Close()}
$hash=(Get-FileHash -LiteralPath $sample).Hash
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $ref $edge 'compound'
if($LASTEXITCODE){throw "$format 复合描边验收失败"}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $sample)
$savedRef=(New-Item -ItemType Directory -Path (Join-Path $ref 'saved')).FullName
$saved=$app.Presentations.Open($edited,-1,0,0)
try {
    $objects=$saved.Slides.Item(1).Shapes
    if($objects.Count -ne 12 -or $objects.Item(3).Line.Style -ne 2 -or $objects.Item(6).Line.Style -ne 4){throw 'PowerPoint 未读回复合线型'}
    if($objects.Item(11).Line.Style -ne 2 -or $objects.Item(12).Line.Style -ne 2){throw '折线或曲线的双线丢失'}
    $saved.Slides.Item(1).Export((Join-Path $savedRef 'reference-1.png'),'PNG',1280,$height)
} finally {$saved.Close()}
$compare=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $edited $savedRef $edge 'stroke-profiles'
if($LASTEXITCODE){throw "$format 保存后描边对照失败"}
$compare=$compare|ConvertFrom-Json
"$format 复合描边已通过修改、PowerPoint 重开和线路采样对照。"
(Join-Path $compare.work '复合描边与 PowerPoint 对照.png')
