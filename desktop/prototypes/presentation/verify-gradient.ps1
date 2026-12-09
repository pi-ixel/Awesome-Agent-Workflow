param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app=New-Object -ComObject PowerPoint.Application
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$extension='pptx'
$ref=(New-Item -ItemType Directory -Path (Join-Path $dir $extension)).FullName
$sample=Join-Path $ref "渐变.$extension"
$doc=$app.Presentations.Add(0)
try {
    $slide=$doc.Slides.Add(1,12)
    foreach($i in 0..3) {
        $shape=$slide.Shapes.AddShape(1,68+385*($i%2),65+210*[Math]::Floor($i/2),230,125)
        $shape.Line.Visible=0
        $shape.Fill.TwoColorGradient($i+1,1)
        $shape.Fill.GradientStops.Item(1).Color.RGB=0x4433ee
        $shape.Fill.GradientStops.Item(2).Color.RGB=0xdd6611
        if($i -eq 0){
            $shape.Fill.GradientStops.Insert(0x22a335,0.62,0.24)|Out-Null
        }
    }
    $doc.SaveAs($sample,24)
    $height=[int][Math]::Round(1280*$doc.PageSetup.SlideHeight/$doc.PageSetup.SlideWidth)
} finally { $doc.Close() }
$original=$app.Presentations.Open($sample,-1,0,0)
try { $original.Slides.Item(1).Export((Join-Path $ref 'reference-1.png'),'PNG',1280,$height) }
finally { $original.Close() }
$hash=(Get-FileHash -LiteralPath $sample).Hash
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $ref $edge gradient
if($LASTEXITCODE){throw "$extension 渐变验收失败"}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $sample)
$reopened=$app.Presentations.Open($edited,-1,0,0)
try {
    $shapes=$reopened.Slides.Item(1).Shapes
    if($shapes.Count -ne 5){throw '原格式往返改变了对象数量'}
    $stops=$shapes.Item(2).Fill.GradientStops
    if($stops.Count -ne 2 -or $stops.Item(1).Color.RGB -ne 0xA6621B -or $stops.Item(2).Color.RGB -ne 0xA8E8F5){
        throw 'PowerPoint 重开后的色标与 CLI 设置不一致'
    }
    $inserted=$shapes.Item(5)
    if($inserted.AutoShapeType -ne 9 -or $inserted.Fill.GradientStops.Count -ne 2 -or $inserted.Fill.GradientStops.Item(1).Color.RGB -ne 0x553399){
        throw 'CLI 新增的椭圆或渐变未写入原格式'
    }
    "$extension 经 PowerPoint 重开保留渐变。像素最大偏差 $($result.delta)。"
    (Join-Path $result.work '渐变与 PowerPoint 对照.png')
} finally {$reopened.Close()}
