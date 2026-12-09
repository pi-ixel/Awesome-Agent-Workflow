param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$file=Join-Path $dir '表格占位符.pptx'
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try{
    $deck.PageSetup.SlideWidth=960
    $deck.PageSetup.SlideHeight=540
    $base=$deck.Slides.Add(1,12)
    $layout=$base.CustomLayout.Duplicate()
    $layout.Name='专用表格版式'
    $layout.Shapes.AddPlaceholder(12,88,110,560,180)|Out-Null
    $base.Delete()
    $page=$deck.Slides.AddSlide(1,$layout)
    $slot=$page.Shapes|Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 12}|Select-Object -First 1
    $slot.Left=112
    $slot.Top=124
    $slot.AlternativeText='原生表格槽位说明'
    $page.Shapes.AddTextbox(1,58,42,390,36).TextFrame.TextRange.Text='季度验收'
    $line=$page.Shapes.AddConnector(1,8,24,80,110)
    $line.Name='连到原空槽位'
    $line.ConnectorFormat.BeginConnect($slot,1)
    $deck.SaveAs($file,24)
    $reference=$page.Duplicate().Item(1)
    $table=$reference.Shapes.AddTable(2,2,112,124,560,66)
    $position=$table.ZOrderPosition
    if($table.PlaceholderFormat.Type -ne 12 -or $reference.Shapes.Item('连到原空槽位').ConnectorFormat.BeginConnected -ne 0){throw 'PowerPoint 未按预期填入原生表格槽位'}
    foreach($r in 1..2){foreach($c in 1..2){
        $fill=$table.Table.Cell($r,$c).Shape.Fill
        $fill.Solid()
        $fill.ForeColor.RGB=if($r -eq 1){0xF6E8DC}else{0xFFFFFF}
    }}
    $reference.Export((Join-Path $dir 'reference-1.png'),'PNG',960,540)
}finally{$deck.Close()}
$hash=(Get-FileHash -LiteralPath $file).Hash
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dir $edge 'table-placeholders'
if($LASTEXITCODE){throw '表格占位符验收失败'}
if((Get-FileHash -LiteralPath $file).Hash -ne $hash){throw '验收原件发生变化'}
$data=$result|ConvertFrom-Json
$saved=Join-Path $data.work (Split-Path -Leaf $file)
$zip=[IO.Compression.ZipFile]::OpenRead($saved)
try{
    foreach($part in $zip.Entries|Where-Object FullName -match '^ppt/slides/[^/]+\.xml$'){
        $reader=[IO.StreamReader]::new($part.Open())
        try{[xml]$xml=$reader.ReadToEnd()}finally{$reader.Dispose()}
        $ns=[Xml.XmlNamespaceManager]::new($xml.NameTable)
        $ns.AddNamespace('p','http://schemas.openxmlformats.org/presentationml/2006/main')
        $marker=$xml.SelectNodes('//p:graphicFrame/p:nvGraphicFramePr/p:nvPr/p:ph[@type="tbl"]',$ns)
        if($marker.Count -ne 1 -or $marker[0].idx -ne $data.index -or $xml.SelectSingleNode('//p:sp/p:nvSpPr/p:nvPr/p:ph[@type="tbl"]',$ns)){
            throw '写回后应剩下一个已填充的原生表格槽位'
        }
    }
}finally{$zip.Dispose()}
$deck=$app.Presentations.Open($saved,-1,0,0)
try{
    if($deck.Slides.Count -ne 3){throw '新增页和复制页未写入'}
    foreach($n in 1..3){
        $page=$deck.Slides.Item($n)
        $table=$page.Shapes|Where-Object {$_.HasTable -eq -1}|Select-Object -First 1
        if(!$table -or $table.Type -ne 14 -or $table.PlaceholderFormat.Type -ne 12){throw 'PowerPoint 未识别到原生表格占位符'}
        $expected=if($n -le 2){@(112,124,560,66)}else{@(88,110,560,84)}
        $frame=@($table.Left,$table.Top,$table.Width,$table.Height)
        for($i=0;$i -lt 4;$i++){
            if([Math]::Abs($frame[$i]-$expected[$i]) -gt 0.1){throw "表格位置不符，第 $n 页 $frame"}
        }
        if($n -le 2){
            if($table.ZOrderPosition -ne $position -or $table.AlternativeText -ne '原生表格槽位说明'){throw '原生叠放顺序或对象说明丢失'}
            if($page.Shapes.Item('连到原空槽位').ConnectorFormat.BeginConnected -ne 0){throw '填入后仍连接到已替换的空槽位'}
            $expectedText=if($n -eq 1){'画布编辑'}else{'副本独立'}
            if($table.Table.Cell(1,1).Shape.TextFrame.TextRange.Text -ne $expectedText){throw '表格内容未保存到对应页'}
        }elseif($table.Name -ne 'CLI 表格' -or $table.Table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '完成'){
            throw 'CLI 创建的表格内容不符'
        }
    }
    $image=Join-Path $data.work 'PowerPoint 重开表格槽位.png'
    $deck.Slides.Item(1).Export($image,'PNG',960,540)
    [pscustomobject]@{work=$data.work;reference=$image;pixels=$data.pixels}|ConvertTo-Json -Compress
}finally{$deck.Close()}
