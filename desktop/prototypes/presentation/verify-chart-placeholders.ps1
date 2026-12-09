param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$file=Join-Path $dir '图表槽位与原生内容.pptx'
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(-1)
try {
    $deck.PageSetup.SlideWidth=960
    $deck.PageSetup.SlideHeight=540
    $base=$deck.Slides.Add(1,12)
    $layout=$base.CustomLayout.Duplicate()
    $layout.Name='专用图表版式'
    $layout.Shapes.AddPlaceholder(8,92,104,580,288)|Out-Null
    $base.Delete()
    $page=$deck.Slides.AddSlide(1,$layout)
    $slot=$page.Shapes|Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 8}|Select-Object -First 1
    $slot.Left=112
    $slot.Top=119
    $page.Shapes.AddTextbox(1,70,36,380,40).TextFrame.TextRange.Text='季度交付'
    $line=$page.Shapes.AddConnector(1,5,10,80,40)
    $line.Name='连到原图表槽位'
    $line.ConnectorFormat.BeginConnect($slot,1)
    $content=$deck.SlideMaster.CustomLayouts|Where-Object {
        $_.Shapes|Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 7}
    }|Select-Object -First 1
    $existingChart=$deck.Slides.AddSlide(2,$content)
    $empty=$existingChart.Shapes|Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 7}|Select-Object -First 1
    $chart=$existingChart.Shapes.AddChart(51,$empty.Left,$empty.Top,$empty.Width,$empty.Height)
    $chart.Name='已有内容图表'
    $existingTable=$deck.Slides.AddSlide(3,$content)
    $empty=$existingTable.Shapes|Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 7}|Select-Object -First 1
    $table=$existingTable.Shapes.AddTable(2,2,$empty.Left,$empty.Top,$empty.Width,120)
    $table.Name='已有内容表格'
    $table.Table.Cell(1,1).Shape.TextFrame.TextRange.Text='原始进度'
    $deck.SaveAs($file,24)
    $deck.Slides.Item(1).Export((Join-Path $dir 'reference-1.png'),'PNG',960,540)
} finally {$deck.Close()}
$hash=(Get-FileHash -LiteralPath $file).Hash
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dir $edge 'chart-placeholders'
if($LASTEXITCODE){throw '图表占位符验收失败'}
if((Get-FileHash -LiteralPath $file).Hash -ne $hash){throw '验收原件发生变化'}
$data=$result|ConvertFrom-Json
$saved=Join-Path $data.work (Split-Path -Leaf $file)
$deck=$app.Presentations.Open($saved,-1,0,0)
try{
    if($deck.Slides.Count -ne 4){throw '新增页未写入'}
    foreach($n in 1..2){
        $shapes=$deck.Slides.Item($n).Shapes
        $chart=$shapes|Where-Object {$_.HasChart -eq -1}|Select-Object -First 1
        if(!$chart -or $chart.Type -ne 14 -or $chart.PlaceholderFormat.Type -ne 8){throw 'PowerPoint 未识别为原生图表占位符'}
        $expected=if($n -eq 1){@(112,119,580,288)}else{@(92,104,580,288)}
        $frame=@($chart.Left,$chart.Top,$chart.Width,$chart.Height)
        for($i=0;$i -lt 4;$i++){
            if([Math]::Abs($frame[$i]-$expected[$i]) -gt 0.1){throw "图表位置不匹配，第 $n 页 $frame"}
        }
        if($n -eq 1 -and ($chart.ZOrderPosition -ne 1 -or $chart.Chart.ChartType -ne 51 -or ($chart.Chart.SeriesCollection(1).Values -join ',') -ne '12,6,5')){
            throw '画布填充后图表层级或数据未保存'
        }
        if($n -eq 1 -and $shapes.Item('连到原图表槽位').ConnectorFormat.BeginConnected -ne 0){throw '图表填充后连线仍绑定已替换的空槽位'}
        if($n -eq 2 -and ($chart.Chart.ChartType -ne 57 -or $chart.Name -ne 'CLI 交付图表')){throw 'CLI 填充的图表类型或名称未保存'}
    }
    $nativeChart=$deck.Slides.Item(3).Shapes.Item('已有内容图表')
    $nativeTable=$deck.Slides.Item(4).Shapes.Item('已有内容表格')
    if($nativeChart.Type -ne 14 -or $nativeChart.Chart.ChartTitle.Text -ne '已更新图表'){throw '已有图表或原生槽位丢失'}
    if($nativeTable.Type -ne 14 -or $nativeTable.Table.Cell(1,1).Shape.TextFrame.TextRange.Text -ne '已更新表格'){throw '已有表格或原生槽位丢失'}
    $image=Join-Path $data.work 'PowerPoint 重开图表槽位.png'
    $deck.Slides.Item(1).Export($image,'PNG',960,540)
    [pscustomobject]@{work=$data.work;reference=$image}|ConvertTo-Json -Compress
}finally{$deck.Close()}
