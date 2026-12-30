param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$Table,[switch]$Group,[switch]$CrossFrame,[switch]$NestedElbow,[switch]$NestedCurve,[switch]$DeepRoute,[switch]$PeerGroup)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app=New-Object -ComObject PowerPoint.Application
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$nestedRoute=$NestedElbow -or $NestedCurve
if ($DeepRoute -and !$nestedRoute) { throw 'DeepRoute 需要指定 NestedElbow 或 NestedCurve' }
$routeCount=if ($DeepRoute) {3} else {1}
function Find-Connector($shapes) {
    for ($i=1; $i -le $shapes.Count; $i++) {
        $shape=$shapes.Item($i)
        if ($shape.Connector -eq -1) { return $shape }
        if ($shape.Type -eq 6) {
            $found=Find-Connector $shape.GroupItems
            if ($found) { return $found }
        }
    }
}
if ($CrossFrame -or $nestedRoute -or $PeerGroup) {
    $sample=Join-Path $dir $(if ($NestedCurve) {'嵌套组合曲线.pptx'} elseif ($NestedElbow) {'嵌套组合折线.pptx'} else {'跨组连线.pptx'})
    $connectorType=if ($NestedCurve) {3} elseif ($NestedElbow) {2} else {1}
    $deck=$app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth=960
        $deck.PageSetup.SlideHeight=540
        $page=$deck.Slides.Add(1,12)
        $inside=$page.Shapes.AddShape(1,100,80,100,60)
        $inside.Name='组内形状'
        $outside=$page.Shapes.AddShape(1,600,270,120,80)
        $outside.Name='组外形状'
        $link=$page.Shapes.AddConnector($connectorType,200,110,600,310)
        if ($DeepRoute -or $PeerGroup) { $link.Line.ForeColor.RGB=0xE000D0 }
        $link.ConnectorFormat.BeginConnect($inside,4)
        $link.ConnectorFormat.EndConnect($outside,2)
        $nativeGroup=$page.Shapes.Range(@($inside.Name,$link.Name)).Group()
        $outer=$nativeGroup
        $insideId=$nativeGroup.GroupItems.Item(1).Id
        $outsideId=$outside.Id
        if ($nestedRoute) {
            $peer=$page.Shapes.AddShape(1,55,380,90,48)
            $peer.Name='外层组合成员'
            $outer=$page.Shapes.Range(@($nativeGroup.Name,$peer.Name)).Group()
            if ($DeepRoute) {
                $peer=$page.Shapes.AddShape(1,165,410,90,48)
                $peer.Name='最外层组合成员'
                $outer=$page.Shapes.Range(@($outer.Name,$peer.Name)).Group()
            }
        }
        $outer.Name='连线所在组合'
        if ($PeerGroup) {
            $peer=$page.Shapes.AddShape(1,780,350,100,64)
            $peer.Name='独立组合成员'
            $targetGroup=$page.Shapes.Range(@($outside.Name,$peer.Name)).Group()
            $targetGroup.Name='独立目标组合'
        }
        $deck.SaveAs($sample,24)
    } finally {$deck.Close()}
    if ($DeepRoute) {
        $zip=[IO.Compression.ZipFile]::Open($sample,'Update')
        try {
            $part='ppt/slides/slide1.xml'
            $reader=[IO.StreamReader]::new($zip.GetEntry($part).Open())
            try { [xml]$fixture=$reader.ReadToEnd() } finally {$reader.Dispose()}
            $inner=$fixture.SelectSingleNode('//*[local-name()="cxnSp"]/parent::*')
            $inner.SelectSingleNode('./*[local-name()="grpSpPr"]/*[local-name()="xfrm"]').SetAttribute('rot','660000')
            $middle=$inner.ParentNode.SelectSingleNode('./*[local-name()="grpSpPr"]/*[local-name()="xfrm"]')
            $middle.SetAttribute('flipH','1')
            $extent=$middle.SelectSingleNode('./*[local-name()="ext"]')
            $extent.SetAttribute('cy',[string][Math]::Round([long]$extent.GetAttribute('cy') * 0.85))
            $geometry=$inner.SelectSingleNode('./*[local-name()="cxnSp"]//*[local-name()="prstGeom"]')
            $geometry.SetAttribute('prst',$(if ($NestedCurve) {'curvedConnector5'} else {'bentConnector5'}))
            $guides=$geometry.SelectSingleNode('./*[local-name()="avLst"]')
            $guides.RemoveAll()
            for ($i=1; $i -le 3; $i++) {
                $guide=$fixture.CreateElement('a','gd',$geometry.NamespaceURI)
                $guide.SetAttribute('name',"adj$i")
                $guide.SetAttribute('fmla',@('val 28000','val 57000','val 75000')[$i - 1])
                $null=$guides.AppendChild($guide)
            }
            $zip.GetEntry($part).Delete()
            $writer=[IO.StreamWriter]::new($zip.CreateEntry($part).Open())
            try { $fixture.Save($writer) } finally {$writer.Dispose()}
        } finally {$zip.Dispose()}
    }
    $hash=(Get-FileHash -LiteralPath $sample).Hash
    $result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge cross-frame-attachment
    if($LASTEXITCODE){throw '跨坐标系连线验收失败'}
    if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
    $verification=$result|ConvertFrom-Json
    $edited=Join-Path $verification.work (Split-Path -Leaf $sample)
    $deck=$app.Presentations.Open($edited,-1,0,0)
    try {
        $shapes=$deck.Slides.Item(1).Shapes
        $nativeGroup=$shapes.Item('连线所在组合')
        if ([Math]::Abs($nativeGroup.Rotation-38) -gt 0.01) { throw 'PowerPoint 重开后连线组合的旋转不符' }
        if ($PeerGroup) {
            $targetGroup=$shapes.Item('独立目标组合')
            if ([Math]::Abs($targetGroup.Rotation-24) -gt 0.01 -or
                [Math]::Abs($targetGroup.Top-310) -gt 0.01 -or $targetGroup.GroupItems.Item('组外形状').Id -ne $outsideId) {
                throw 'PowerPoint 重开后独立目标组合的位置或成员不符'
            }
        } elseif ([Math]::Abs($shapes.Item('组外形状').Top-320) -gt 0.01) {
            throw 'PowerPoint 重开后组外形状的位置不符'
        }
        if ($nestedRoute) {
            $connector=Find-Connector $nativeGroup.GroupItems
            if ($connector.ConnectorFormat.Type -ne $connectorType -or $connector.Adjustments.Count -ne $routeCount) {
                throw 'PowerPoint 未保留嵌套连线类型或调整点数量'
            }
            for ($i=1; $i -le $routeCount; $i++) {
                if ([Math]::Abs($connector.Adjustments.Item($i)-$verification.adjustments[$i - 1]) -gt 0.0001) {
                    throw "PowerPoint 未保留嵌套连线的原生调整点 $i"
                }
            }
        }
        if ($DeepRoute -or $PeerGroup) {
            $deck.Slides.Item(1).Export((Join-Path $dir 'PowerPoint 跨组连线.png'),'PNG',960,540)
        }
    } finally {$deck.Close()}
    $zip=[IO.Compression.ZipFile]::OpenRead($edited)
    try {
        $reader=[IO.StreamReader]::new($zip.GetEntry('ppt/slides/slide1.xml').Open())
        try { [xml]$xml=$reader.ReadToEnd() } finally {$reader.Dispose()}
        $start=$xml.SelectSingleNode('//*[local-name()="grpSp"]//*[local-name()="stCxn"]')
        $end=$xml.SelectSingleNode('//*[local-name()="grpSp"]//*[local-name()="endCxn"]')
        if($start.GetAttribute('id') -ne $insideId -or $start.GetAttribute('idx') -ne 3 -or
           $end.GetAttribute('id') -ne $outsideId -or $end.GetAttribute('idx') -ne 1){throw '原生跨组连接的对象或位置索引不符'}
        if ($nestedRoute) {
            $connector=$xml.SelectSingleNode('//*[local-name()="cxnSp"]')
            $depth=$connector.SelectNodes('ancestor::*[local-name()="grpSp"]').Count
            $geometry=$connector.SelectSingleNode('.//*[local-name()="prstGeom"]')
            $preset=$(if ($NestedCurve) {'curvedConnector'} else {'bentConnector'}) + ($routeCount + 2)
            if ($depth -ne $(if ($DeepRoute) {3} else {2}) -or $geometry.GetAttribute('prst') -ne $preset) {
                throw 'PPTX 未保留组合层级与连线预设'
            }
            for ($i=1; $i -le $routeCount; $i++) {
                $adjusted=$geometry.SelectSingleNode(".//*[local-name()='gd'][@name='adj$i']")
                $expected='val '+[Math]::Round($verification.adjustments[$i - 1]*100000)
                if ($adjusted.GetAttribute('fmla') -ne $expected) {
                    throw "PPTX 未保留原生连线调整点 $i"
                }
            }
        }
    } finally {$zip.Dispose()}
    "$edited 已验证组内连线的跨坐标系绑定、移动、撤销和 PowerPoint 重开。"
    return
}
if ($Group) {
    $sample=Join-Path $dir '组合连线.pptx'
    $deck=$app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth=960
        $deck.PageSetup.SlideHeight=540
        $page=$deck.Slides.Add(1,12)
        $a=$page.Shapes.AddShape(1,130,120,120,80)
        $b=$page.Shapes.AddShape(1,280,155,100,65)
        $a.Name='组内 A'
        $b.Name='组内 B'
        $nativeGroup=$page.Shapes.Range(@($a.Name,$b.Name)).Group()
        if($nativeGroup.ConnectionSiteCount -ne 0){throw 'PowerPoint 组合的原生连接点发生变化'}
        $nativeGroup.Rotation=30
        $line=$page.Shapes.AddConnector(1,420,320,670,390)
        $targetTable=$page.Shapes.AddTable(2,2,580,350,220,100)
        $targetTable.Name='组外表格'
        $deck.SaveAs($sample,24)
    } finally {$deck.Close()}
    $hash=(Get-FileHash -LiteralPath $sample).Hash
    $result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge group-attachment
    if($LASTEXITCODE){throw '组合成员连接点验收失败'}
    if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
    $edited=Join-Path ($result|ConvertFrom-Json).work (Split-Path -Leaf $sample)
    $deck=$app.Presentations.Open($edited,-1,0,0)
    try {
        $shapes=$deck.Slides.Item(1).Shapes
        $nativeGroup=$shapes.Item(1)
        if([Math]::Abs($nativeGroup.Rotation-45) -gt 0.01){throw '旋转组合保存失败'}
        foreach($index in 2,4){
            $connector=$shapes.Item($index).ConnectorFormat
            $memberIndex=$index/2
            if(!$connector.BeginConnected -or $connector.BeginConnectedShape.Id -ne $nativeGroup.GroupItems.Item($memberIndex).Id -or
                $connector.BeginConnectionSite -ne 1){throw 'PowerPoint 重开后组合成员连接点不符'}
        }
        $savedLine=$shapes.Item(2)
        $targetTable=$shapes.Item(3)
        if(!$savedLine.ConnectorFormat.EndConnected -or $savedLine.ConnectorFormat.EndConnectedShape.Id -ne $targetTable.Id -or
           $savedLine.ConnectorFormat.EndConnectionSite -ne 3 -or [Math]::Abs($targetTable.Top+$targetTable.Height/2-270) -gt 0.1){
            throw 'PowerPoint 重开后混合对齐的表格连接或边界不符'
        }
        $reference=$shapes.AddConnector(1,500,400,790,430)
        $reference.ConnectorFormat.BeginConnect($nativeGroup.GroupItems.Item(1),1)
        if([Math]::Abs($savedLine.Left-$reference.Left) -gt 0.15 -or
           [Math]::Abs($savedLine.Top-$reference.Top) -gt 0.15){throw '保存的连线端点与 PowerPoint 原生连接点坐标不符'}
    } finally {$deck.Saved=-1;$deck.Close()}
    "$edited 已验证组合成员绑定、组合变换与 PowerPoint 原生重开。"
    return
}
if ($Table) {
    $sample=Join-Path $dir '表格连线.pptx'
    $deck=$app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth=960
        $deck.PageSetup.SlideHeight=540
        $page=$deck.Slides.Add(1,12)
        $target=$page.Shapes.AddTable(2,2,155,120,200,120)
        $target.Name='交付表格'
        $target.Table.Cell(1,1).Shape.TextFrame.TextRange.Text='进度'
        $line=$page.Shapes.AddConnector(1,255,120,500,65)
        $line.ConnectorFormat.BeginConnect($target,1)
        $deck.SaveAs($sample,24)
    } finally {$deck.Close()}
    $hash=(Get-FileHash -LiteralPath $sample).Hash
    $result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge table-attachment
    if($LASTEXITCODE){throw '表格连接点验收失败'}
    if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
    $edited=Join-Path ($result|ConvertFrom-Json).work (Split-Path -Leaf $sample)
    $deck=$app.Presentations.Open($edited,-1,0,0)
    try {
        $shapes=$deck.Slides.Item(1).Shapes
        $tableShape=$shapes.Item(1)
        if($tableShape.Table.Rows.Count -ne 3 -or $shapes.Count -ne 3){throw '表格或连线未保存'}
        foreach($index in 2,3){
            $line=$shapes.Item($index).ConnectorFormat
            if(!$line.BeginConnected -or $line.BeginConnectedShape.Id -ne $tableShape.Id -or $line.BeginConnectionSite -ne ($index+1)){
                throw 'PowerPoint 重开的原生表格连接点不匹配'
            }
        }
        $before=$shapes.Item(2).Top+$shapes.Item(2).Height
        $tableShape.Top+=20
        $after=$shapes.Item(2).Top+$shapes.Item(2).Height
        if([Math]::Abs($after-$before-20) -gt 0.1){throw 'PowerPoint 移动表格时连线没有跟随'}
    } finally {$deck.Saved=-1;$deck.Close()}
    "$edited 已验证表格连接点、增行撤销和 PowerPoint 重开。"
    return
}
$deck=$app.Presentations.Add(0)
try {
    $page=$deck.Slides.Add(1,12)
    $targets=@()
    foreach($i in 0..3){
        $target=$page.Shapes.AddShape((1,9,7,4)[$i],120+170*$i,115,100,80)
        $target.Fill.ForeColor.RGB=0xDEEFCC
        $target.Line.ForeColor.RGB=0x554026
        $target.Line.Weight=2.25
        $targets+=$target
    }
    foreach($i in 0..2){
        $line=$page.Shapes.AddConnector(($i+1),200,155,800,300)
        $line.Line.ForeColor.RGB=0x554026
        $line.Line.Weight=2.25
        $site=if($i -eq 2){2}else{4}
        $line.ConnectorFormat.BeginConnect($targets[$i],$site)
        $line.ConnectorFormat.EndConnect($targets[$i+1],2)
        $line.Line.EndArrowheadStyle=2
    }
    $deck.SaveAs((Join-Path $dir '附着.pptx'),24)
    $height=[int][Math]::Round(1280*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
    $page.Export((Join-Path $dir 'reference-1.png'),'PNG',1280,$height)
} finally {$deck.Close()}

$extension='pptx'
$sample=Join-Path $dir "附着.$extension"
$hash=(Get-FileHash -LiteralPath $sample).Hash
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge attachment
if($LASTEXITCODE){throw "$extension 附着连线验收失败"}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $sample)
$doc=$app.Presentations.Open($edited,-1,0,0)
try {
    if($doc.Slides.Count -ne 2){throw '复制页不存在'}
    foreach($page in $doc.Slides){
        $shapes=$page.Shapes
        if($shapes.Count -ne 8){throw '连线或连接对象丢失'}
        $line=$shapes.Item(5).ConnectorFormat
        if(!$line.BeginConnected -or $line.BeginConnectedShape.Id -ne $shapes.Item(1).Id -or $line.BeginConnectionSite -ne 3){throw '起点没有保存到矩形底部'}
        if(!$line.EndConnected -or $line.EndConnectedShape.Id -ne $shapes.Item(2).Id -or $line.EndConnectionSite -ne 2){throw '终点绑定丢失'}
        $curve=$shapes.Item(7).ConnectorFormat
        if($curve.EndConnectedShape.Id -ne $shapes.Item(2).Id -or $curve.EndConnectionSite -ne 5){throw 'CLI 改绑没有保存'}
        $created=$shapes.Item(8).ConnectorFormat
        if($created.Type -ne 2 -or $created.BeginConnectedShape.Id -ne $shapes.Item(4).Id -or $created.BeginConnectionSite -ne 2 -or $created.EndConnectedShape.Id -ne $shapes.Item(1).Id -or $created.EndConnectionSite -ne 4){throw 'CLI 新建连线的方向或连接点没有保存'}
        $oldLeft=$shapes.Item(1).Left
        $oldLine=$shapes.Item(5).Left
        $shapes.Item(1).Left=$oldLeft+15
        if([Math]::Abs($oldLine-$shapes.Item(5).Left) -lt 1){throw '在 PowerPoint 内移动对象，连线没有跟随'}
    }
    "$edited 已验证两个页面上的连接对象、连接点与 PowerPoint 内的移动跟随。"
    (Join-Path $result.work '附着连线与 PowerPoint 对照.png')
} finally {$doc.Saved=-1;$doc.Close()}
