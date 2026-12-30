param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$file=Join-Path $dir '通用内容槽位.pptx'
$asset=Join-Path $dir '图片区块.png'
$largeAsset=Join-Path $dir '大图.jpg'
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
Add-Type -AssemblyName System.Drawing
$bitmap=[System.Drawing.Bitmap]::new(300,180)
$graphics=[System.Drawing.Graphics]::FromImage($bitmap)
try{
    $bitmap.SetResolution(144,144)
    $graphics.Clear([System.Drawing.Color]::SteelBlue)
    $graphics.FillRectangle([System.Drawing.Brushes]::DarkOrange,150,0,150,180)
    $bitmap.Save($asset,[System.Drawing.Imaging.ImageFormat]::Png)
}finally{$graphics.Dispose();$bitmap.Dispose()}
$large=[System.Drawing.Bitmap]::new(1600,1200)
$graphics=[System.Drawing.Graphics]::FromImage($large)
try{
    $large.SetResolution(144,144)
    $graphics.Clear([System.Drawing.Color]::SteelBlue)
    $large.Save($largeAsset,[System.Drawing.Imaging.ImageFormat]::Jpeg)
}finally{$graphics.Dispose();$large.Dispose()}
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try{
    $deck.PageSetup.SlideWidth=960
    $deck.PageSetup.SlideHeight=540
    $layout=$deck.SlideMaster.CustomLayouts.Item(2)
    foreach($n in 1..5){
        $page=$deck.Slides.AddSlide($n,$layout)
        $page.Shapes.Title.TextFrame.TextRange.Text="季度交付 $n"
        $content=$page.Shapes|Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 7}|Select-Object -First 1
        $content.AlternativeText="原槽位说明 $n"
        if($n -eq 1){
            $content.Left=108
            $line=$page.Shapes.AddConnector(1,4,16,70,121)
            $line.Name='连到通用空槽'
            $line.ConnectorFormat.BeginConnect($content,1)
        }
        if($n -in 2,4){$content.TextFrame.TextRange.Text="原有内容 $n"}
    }
    $deck.SaveAs($file,24)
    $preview=$deck.Slides.Item(1).Duplicate().Item(1)
    $content=$preview.Shapes|Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 7}|Select-Object -First 1
    $refPicture=$preview.Shapes.AddPicture($asset,0,-1,$content.Left,$content.Top,$content.Width,$content.Height)
    if($refPicture.Type -ne 14 -or $refPicture.PlaceholderFormat.Type -ne 7){throw 'PowerPoint 参考图片未进入通用槽位'}
    $preview.Export((Join-Path $dir 'reference-1.png'),'PNG',960,540)
    $smallFrame=@($refPicture.Left,$refPicture.Top,$refPicture.Width,$refPicture.Height)
    $right=$deck.Slides.Item(6)
    $content=$right.Shapes.Placeholders.Item(2)
    $largePicture=$right.Shapes.AddPicture($largeAsset,0,-1,$content.Left,$content.Top,$content.Width,$content.Height)
    $largeFrame=@($largePicture.Left,$largePicture.Top,$largePicture.Width,$largePicture.Height)
    ConvertTo-Json -Compress -InputObject @{small=$smallFrame;large=$largeFrame} | Set-Content -LiteralPath (Join-Path $dir 'picture-frames.json') -Encoding utf8NoBOM
}finally{$deck.Close()}
$hash=(Get-FileHash -LiteralPath $file).Hash
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dir $edge 'content-placeholders'
if($LASTEXITCODE){throw '通用内容槽位验收失败'}
if((Get-FileHash -LiteralPath $file).Hash -ne $hash){throw '验收原件发生变化'}
$data=$result|ConvertFrom-Json
$saved=Join-Path $data.work (Split-Path -Leaf $file)
$deck=$app.Presentations.Open($saved,-1,0,0)
try{
    if($deck.Slides.Count -ne 7){throw '复制页或新增页未写入'}
    foreach($n in 1..7){
        $page=$deck.Slides.Item($n)
        $items=@($page.Shapes|Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 7})
        if($items.Count -ne 1){throw "第 $n 页的通用内容槽位数量不同"}
        $content=$items[0]
        if($n -in 1,2){
            if($content.PlaceholderFormat.ContainedType -ne 13 -or $content.AlternativeText -ne '原槽位说明 1'){throw '图片或原有槽位说明丢失'}
            if($page.Shapes.Item('连到通用空槽').ConnectorFormat.BeginConnectedShape.Id -ne $content.Id){throw '图片连接丢失'}
        }elseif($n -eq 3){
            if($content.HasTable -ne -1 -or $content.Table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '通过' -or $content.AlternativeText -ne '原槽位说明 2'){throw '表格内容或槽位说明丢失'}
        }elseif($n -eq 4){
            if($content.HasChart -ne -1 -or $content.Chart.ChartTitle.Text -ne '通用槽位图表'){throw '图表内容丢失'}
        }elseif($n -eq 5 -and $content.TextFrame.TextRange.Text -ne '原有内容 4'){
            throw '未参与替换的文字被修改'
        }elseif($n -eq 7 -and ($content.HasTable -ne -1 -or $content.Table.Cell(1,1).Shape.TextFrame.TextRange.Text -ne '附加表格')){
            throw '从草稿新建的空文字槽位未正确写入表格'
        }
        if($n -in 1,2,6){
            $expected=if($n -eq 6){$largeFrame}else{$smallFrame}
            $actual=@($content.Left,$content.Top,$content.Width,$content.Height)
            if($content.PlaceholderFormat.ContainedType -ne 13){throw '图片没有保留在通用槽位'}
            for($i=0;$i -lt 4;$i++){
                if([Math]::Abs($actual[$i]-$expected[$i]) -gt 0.06){throw "第 $n 页图片居中比例与 PowerPoint 不同"}
            }
        }
    }
    $image=Join-Path $data.work 'PowerPoint 重开通用内容槽位.png'
    $deck.Slides.Item(1).Export($image,'PNG',960,540)
    [pscustomobject]@{work=$data.work;reference=$image;pixels=$data.pixels}|ConvertTo-Json -Compress
}finally{$deck.Close()}
