param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
$source=Join-Path $dir '连线.pptx'
try {
    $page=$deck.Slides.Add(1,12)
    foreach($i in 0..7){
        $x=60+480*[Math]::Floor($i/4)
        $y=38+126*($i%4)
        $type=if($i -lt 4){2}else{3}
        $shape=$page.Shapes.AddConnector($type,$x,$y,$x+220,$y+62)
        $shape.Line.ForeColor.RGB=0x554026
        $shape.Line.Weight=2.25
        $shape.Line.EndArrowheadStyle=2
    }
    $deck.SaveAs($source,24)
} finally {$deck.Close()}

# PowerPoint VBA 的 AddConnector 只能指定连线类，按原生 XML 写入各类的段数和调整点。
$zip=[IO.Compression.ZipFile]::Open($source,[IO.Compression.ZipArchiveMode]::Update)
try {
    $path='ppt/slides/slide1.xml'
    $entry=$zip.GetEntry($path)
    $reader=[IO.StreamReader]::new($entry.Open())
    try {[xml]$xml=$reader.ReadToEnd()}finally{$reader.Dispose()}
    $i=0
    foreach($properties in $xml.SelectNodes("//*[local-name()='cxnSp']/*[local-name()='spPr']")){
        $preset=$properties.SelectSingleNode("*[local-name()='prstGeom']")
        $segments=2+$i%4
        $name=if($i -lt 4){'bentConnector'}else{'curvedConnector'}
        $preset.SetAttribute('prst',"$name$segments")
        $adjust=$preset.SelectSingleNode("*[local-name()='avLst']")
        $adjust.RemoveAll()
        $values=30000,65000,78000
        for($j=0;$j -lt $segments-2;$j++){
            $guide=$xml.CreateElement('a','gd',$preset.NamespaceURI)
            $guide.SetAttribute('name',"adj$($j+1)")
            $guide.SetAttribute('fmla',"val $($values[$j])")
            [void]$adjust.AppendChild($guide)
        }
        if($i -eq 1){
            $transform=$properties.SelectSingleNode("*[local-name()='xfrm']")
            $transform.SetAttribute('rot','1800000')
            $transform.SetAttribute('flipH','1')
        }
        $i++
    }
    $entry.Delete()
    $writer=[IO.StreamWriter]::new($zip.CreateEntry($path).Open())
    try {$xml.Save($writer)}finally{$writer.Dispose()}
} finally {$zip.Dispose()}

$deck=$app.Presentations.Open($source,-1,0,0)
try {
    $height=[int][Math]::Round(1280*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
    $deck.Slides.Item(1).Export((Join-Path $dir 'reference-1.png'),'PNG',1280,$height)
} finally {$deck.Close()}

$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$sample=$source
$hash=(Get-FileHash -LiteralPath $sample).Hash
$references=$dir
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $references $edge route
if($LASTEXITCODE){throw "$sample 连接符验收失败"}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $sample)
$deck=$app.Presentations.Open($edited,-1,0,0)
try {
    $shapes=$deck.Slides.Item(1).Shapes
    if($shapes.Count -ne 10){throw '重开后连线数量不一致'}
    for($i=1;$i -le 10;$i++){
        $shape=$shapes.Item($i)
        $type=if($i -le 4 -or $i -eq 9){2}else{3}
        if($shape.Connector -ne -1 -or $shape.ConnectorFormat.Type -ne $type){throw "第 $i 项连线类型不一致"}
        $wanted=$result.routes[$i-1]
        if($shape.Adjustments.Count -ne $wanted.Count){throw "第 $i 项调整点数量不一致"}
        for($j=1;$j -le $wanted.Count;$j++){
            if([Math]::Abs($shape.Adjustments.Item($j)-$wanted[$j-1]) -gt .00006){throw "第 $i 项调整点 $j 未保存"}
        }
    }
    if([Math]::Abs($shapes.Item(2).Rotation-30) -gt 0.01){throw '旋转折线角度未保留'}
    if($shapes.Item(10).Line.EndArrowheadStyle -ne 2){throw '新增曲线箭头未保存'}
    "$edited 已验证原生折线和曲线的段数、调整点、旋转与箭头。"
    "每条连线的 19 个轨迹采样点中，命中 PowerPoint 参考像素的数量为 $($result.matches -join ', ')"
    (Join-Path $result.work '连接符与 PowerPoint 对照.png')
} finally {$deck.Close()}
