param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$Insert,[switch]$Remove,[switch]$Placeholder,[switch]$FillPlaceholder,[switch]$Gif,[switch]$Bmp,[switch]$BmpRle,[switch]$BmpBitfields,[switch]$Svg,[switch]$SvgFallback,[switch]$Appearance,[switch]$Tile,[ValidateSet("emf","wmf")][string]$Metafile,[ValidateSet("ellipse","roundRect","triangle")][string]$Mask,[switch]$ChangeMask,[switch]$AdjustMask)
$ErrorActionPreference='Stop'
$Svg = $Svg -or $SvgFallback
if($ChangeMask -or $AdjustMask){$Mask='roundRect'}
$savedMask=if($ChangeMask){'triangle'}else{$Mask}
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample=Join-Path $dir '图片验收.pptx'
$asset=Join-Path $dir 'image.png'
Add-Type -AssemblyName System.Drawing
$bitmap=[System.Drawing.Bitmap]::new(240,140)
$canvas=[System.Drawing.Graphics]::FromImage($bitmap)
try {
    $canvas.Clear([System.Drawing.Color]::White)
    $canvas.FillRectangle([System.Drawing.Brushes]::CornflowerBlue,0,0,120,70)
    $canvas.FillRectangle([System.Drawing.Brushes]::SeaGreen,120,0,120,70)
    $canvas.FillRectangle([System.Drawing.Brushes]::Orange,0,70,120,70)
    $canvas.FillRectangle([System.Drawing.Brushes]::IndianRed,120,70,120,70)
    $bitmap.Save($asset,[System.Drawing.Imaging.ImageFormat]::Png)
    if($Insert){$bitmap.Save((Join-Path $dir 'image.jpg'),[System.Drawing.Imaging.ImageFormat]::Jpeg)}
    if($BmpBitfields){
        $Bmp=$true
        $Insert=$true
        $asset=Join-Path $dir 'image.bmp'
        $bmpAlternate=Join-Path $dir 'bitfields32.bmp'
        foreach($bitDepth in 16,32){
            $stream=[IO.MemoryStream]::new()
            $writer=[IO.BinaryWriter]::new($stream)
            try{
                $dib,$height,$offset,$masks,$colors,$path=if($bitDepth -eq 16){
                    40,-140,66,@(0xf800,0x07e0,0x001f),@(0xf800,0x07e0,0x001f,0xffe0),$asset
                }else{
                    108,140,122,@(0x000000ff,0x0000ff00,0x00ff0000),@(0x000000ff,0x0000ff00,0x00ff0000,0x0000ffff),$bmpAlternate
                }
                $imageSize=240*140*$bitDepth/8
                $writer.Write([byte[]]@(0x42,0x4d))
                foreach($value in @(($offset+$imageSize),0,$offset,$dib,240,$height)){
                    $writer.Write([int]$value)
                }
                $writer.Write([uint16]1)
                $writer.Write([uint16]$bitDepth)
                foreach($value in @(3,$imageSize,5669,3780,0,0)+$masks){
                    $writer.Write([int]$value)
                }
                if($dib -eq 108){
                    $writer.Write([int]0)
                    $writer.Write([int]0x73524742)
                    $writer.Write([byte[]]::new(48))
                }
                for($row=0;$row -lt 140;$row++){
                    $first=if(($height -lt 0) -eq ($row -lt 70)){0}else{2}
                    for($col=0;$col -lt 240;$col++){
                        $value=$colors[$first+[int]($col -ge 120)]
                        if($bitDepth -eq 16){$writer.Write([uint16]$value)}else{$writer.Write([uint32]$value)}
                    }
                }
                [IO.File]::WriteAllBytes($path,$stream.ToArray())
            }finally{$writer.Dispose();$stream.Dispose()}
        }
    }elseif($BmpRle){
        $Bmp=$true
        $Insert=$true
        $asset=Join-Path $dir 'image.bmp'
        $bmpAlternate=Join-Path $dir 'rle4.bmp'
        $palette=[byte[]]@(237,149,100,0, 87,139,46,0, 0,165,255,0, 92,92,205,0)
        foreach($bitDepth in 8,4){
            $path=if($bitDepth -eq 8){$asset}else{$bmpAlternate}
            $compression=if($bitDepth -eq 8){1}else{2}
            $stream=[IO.MemoryStream]::new()
            $writer=[IO.BinaryWriter]::new($stream)
            try{
                $offset=54+$palette.Length
                $imageSize=140*6+2
                $writer.Write([byte[]]@(0x42,0x4d))
                foreach($value in @(($offset+$imageSize),0,$offset,40,240,140)){
                    $writer.Write([int]$value)
                }
                $writer.Write([uint16]1)
                $writer.Write([uint16]$bitDepth)
                foreach($value in @($compression,$imageSize,5669,3780,4,4)){
                    $writer.Write([int]$value)
                }
                $writer.Write($palette)
                for($row=0;$row -lt 140;$row++){
                    $left=if($row -lt 70){2}else{0}
                    $right=$left+1
                    if($bitDepth -eq 4){$left*=17;$right*=17}
                    $writer.Write([byte[]]@(120,$left,120,$right,0,0))
                }
                $writer.Write([byte[]]@(0,1))
                [IO.File]::WriteAllBytes($path,$stream.ToArray())
            }finally{$writer.Dispose();$stream.Dispose()}
        }
    }elseif($Bmp){
        $Insert=$true
        $asset=Join-Path $dir 'image.bmp'
        $rgb=$bitmap.Clone([Drawing.Rectangle]::new(0,0,240,140),[Drawing.Imaging.PixelFormat]::Format24bppRgb)
        try {
            $rgb.SetResolution(144,96)
            $rgb.Save($asset,[Drawing.Imaging.ImageFormat]::Bmp)
        } finally {$rgb.Dispose()}
        $bytes=[IO.File]::ReadAllBytes($asset)
        $offset=[BitConverter]::ToInt32($bytes,10)
        $topDown=[byte[]]$bytes.Clone()
        [Array]::Copy([BitConverter]::GetBytes([int]-140),0,$topDown,22,4)
        for($row=0;$row -lt 140;$row++){
            [Array]::Copy($bytes,$offset+(139-$row)*720,$topDown,$offset+$row*720,720)
        }
        $bmpAlternate=Join-Path $dir 'top-down.bmp'
        [IO.File]::WriteAllBytes($bmpAlternate,$topDown)
    }
} finally {$canvas.Dispose(); $bitmap.Dispose()}
if($Gif){
    $Insert=$true
    $asset=Join-Path $dir 'loop.gif'
    python -c "from PIL import Image; a=Image.new('RGB',(240,140),'#e03030'); b=Image.new('RGB',(240,140),'#2060df'); a.save(__import__('sys').argv[1],save_all=True,append_images=[b],duration=[350,350],loop=0)" $asset
    if($LASTEXITCODE){throw '生成 GIF 验收样本需要 Python 和 Pillow'}
}
if($Svg){
    $asset=Join-Path $dir 'image.svg'
    @'
<svg xmlns="http://www.w3.org/2000/svg" width="240" height="140" viewBox="0 0 240 140">
  <path fill="#6495ed" d="M0 0h120v70H0z"/>
  <path fill="#2e8b57" d="M120 0h120v70H120z"/>
  <path fill="#ffa500" d="M0 70h120v70H0z"/>
  <path fill="#cd5c5c" d="M120 70h120v70H120z"/>
  <circle fill="#384787" cx="78" cy="40" r="9"/>
</svg>
'@ | Set-Content -LiteralPath $asset -Encoding utf8NoBOM
    if($Insert){
        $svgAlternate=Join-Path $dir 'viewbox.svg'
        $source=Get-Content -LiteralPath $asset -Raw -Encoding utf8
        $source.Replace('width="240" height="140" ', '') |
            Set-Content -LiteralPath $svgAlternate -Encoding utf8NoBOM
    }
}
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    if($Placeholder -or $FillPlaceholder){
        $layout=$deck.SlideMaster.CustomLayouts | Where-Object {
            $_.Shapes | Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 18}
        } | Select-Object -First 1
        $slide=$deck.Slides.AddSlide(1,$layout)
    }else{$slide=$deck.Slides.Add(1,12)}
    if($Metafile){
        $asset=Join-Path $dir "image.$Metafile"
        $colors=0xED9564,0x578B2E,0x00A5FF,0x5C5CCD
        for($i=0; $i -lt 4; $i++){
            $rectangle=$slide.Shapes.AddShape(1,10+(($i % 2)*120),10+([Math]::Floor($i/2)*70),120,70)
            $rectangle.Fill.ForeColor.RGB=$colors[$i]
            $rectangle.Line.Visible=0
        }
        $sampleGroup=$slide.Shapes.Range([object[]]@(1,2,3,4)).Group()
        $format=if($Metafile -eq 'emf'){5}else{4}
        $sampleGroup.Export($asset,$format)
        if($Insert){
            $alternateFormat=if($Metafile -eq 'emf'){'wmf'}else{'emf'}
            $metafileAlternate=Join-Path $dir "image.$alternateFormat"
            $format=if($alternateFormat -eq 'emf'){5}else{4}
            $sampleGroup.Export($metafileAlternate,$format)
        }
        $sampleGroup.Delete()
        Set-Content (Join-Path $dir 'metafile-image') -Value $Metafile
    }
    if(!$Insert -and !$FillPlaceholder){
        $picture=$slide.Shapes.AddPicture($asset,0,-1,144,112,256,149.33)
        $picture.Name='交付示意图'
        if($Mask){
            $picture.AutoShapeType=@{ellipse=9;roundRect=5;triangle=7}[$Mask]
            if($Mask -eq 'roundRect'){ $picture.Adjustments.Item(1)=0.3 }
            Set-Content (Join-Path $dir 'picture-mask') -Value $Mask
            if($ChangeMask){Set-Content (Join-Path $dir 'picture-mask-edit') -Value $savedMask}
            if($AdjustMask){Set-Content (Join-Path $dir 'picture-mask-adjust') -Value '20533'}
        }
    }
    $title=$slide.Shapes.AddTextbox(1,144,65,400,32)
    $title.TextFrame.TextRange.Text='图片进度'
    if($FillPlaceholder){
        $slot=$slide.Shapes | Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 18} | Select-Object -First 1
        $line=$slide.Shapes.AddConnector(1,5,10,80,40)
        $line.Name='连接图片槽位'
        $line.ConnectorFormat.BeginConnect($slot,1)
    }
    $height=[int][Math]::Round(960*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
    if($FillPlaceholder){
        $deck.SaveAs($sample,24)
        $ref=$slide.Duplicate().Item(1)
        $referencePicture=$ref.Shapes.AddPicture($asset,0,-1,144,112,256,149.33)
        $pictureOrder=$referencePicture.ZOrderPosition
        $ref.Export((Join-Path $dir 'reference-1.png'),'PNG',960,$height)
    }else{
        $deck.SaveAs($sample,24)
        $slide.Export((Join-Path $dir 'reference-1.png'),'PNG',960,$height)
        if(($Metafile -or $Svg) -and $Insert){
            $alternate=if($Metafile){$metafileAlternate}else{$svgAlternate}
            $sizes=@(foreach($inputFile in $asset,$alternate){
                $native=$slide.Shapes.AddPicture($inputFile,0,-1,0,0,-1,-1)
                ,@(($native.Width/0.75),($native.Height/0.75))
                $native.Delete()
            })
            ConvertTo-Json -Compress -InputObject $sizes |
                Set-Content -LiteralPath (Join-Path $dir 'vector-size.json') -Encoding utf8NoBOM
        }
        if($Bmp){
            $native=$slide.Shapes.AddPicture($asset,0,-1,0,0,-1,-1)
            ConvertTo-Json -Compress -InputObject @(($native.Width/0.75),($native.Height/0.75)) |
                Set-Content -LiteralPath (Join-Path $dir 'bmp-size.json') -Encoding utf8NoBOM
        }
    }
} finally {$deck.Close()}
if($SvgFallback -or $Appearance -or $Tile){
    $zip=[IO.Compression.ZipFile]::Open($sample,'Update')
    try{
        function Update-PicturePart([string]$name,[scriptblock]$update){
            $entry=$zip.GetEntry($name)
            $reader=[IO.StreamReader]::new($entry.Open())
            try{[xml]$doc=$reader.ReadToEnd()}finally{$reader.Dispose()}
            & $update $doc
            $entry.Delete()
            $stream=$zip.CreateEntry($name).Open()
            try{$doc.Save($stream)}finally{$stream.Dispose()}
        }
        $drawing='http://schemas.openxmlformats.org/drawingml/2006/main'
        if($Tile){
            Update-PicturePart 'ppt/slides/slide1.xml' {
                param($doc)
                $stretch=$doc.SelectSingleNode("//*[local-name()='pic']/*[local-name()='blipFill']/*[local-name()='stretch']")
                $tile=$doc.CreateElement('a','tile',$drawing)
                $tile.SetAttribute('sx','40000')
                $tile.SetAttribute('sy','45000')
                $tile.SetAttribute('tx','95250')
                $tile.SetAttribute('ty','57150')
                $tile.SetAttribute('algn','tl')
                $tile.SetAttribute('flip','xy')
                [void]$stretch.ParentNode.ReplaceChild($tile,$stretch)
            }
        }elseif($Appearance){
            Update-PicturePart 'ppt/slides/slide1.xml' {
                param($doc)
                $ns=[Xml.XmlNamespaceManager]::new($doc.NameTable)
                $ns.AddNamespace('a',$drawing)
                $blip=$doc.SelectSingleNode('//a:blip',$ns)
                $alpha=$doc.CreateElement('a','alphaModFix',$drawing)
                $alpha.SetAttribute('amt','45000')
                [void]$blip.PrependChild($alpha)
                $rect=$doc.SelectSingleNode('//a:stretch/a:fillRect',$ns)
                $rect.SetAttribute('l','15000')
                $rect.SetAttribute('t','10000')
                $rect.SetAttribute('r','-10000')
                $rect.SetAttribute('b','12000')
            }
        }else{
            $relationship='http://schemas.openxmlformats.org/officeDocument/2006/relationships'
            $vector='http://schemas.microsoft.com/office/drawing/2016/SVG/main'
            $stream=$zip.CreateEntry('ppt/media/svg-fallback.png').Open()
            try{$stream.Write([IO.File]::ReadAllBytes((Join-Path $dir 'image.png')))}finally{$stream.Dispose()}
            Update-PicturePart '[Content_Types].xml' {
                param($doc)
                if(!$doc.SelectSingleNode('/*/*[@Extension="png"]')){
                    $part=$doc.DocumentElement.AppendChild($doc.CreateElement('Default',$doc.DocumentElement.NamespaceURI))
                    $part.SetAttribute('Extension','png')
                    $part.SetAttribute('ContentType','image/png')
                }
            }
            Update-PicturePart 'ppt/slides/slide1.xml' {
                param($doc)
                $ns=[Xml.XmlNamespaceManager]::new($doc.NameTable)
                $ns.AddNamespace('a',$drawing)
                $blip=$doc.SelectSingleNode('//a:blip',$ns)
                $ns.AddNamespace('asvg',$vector)
                $svg=$blip.SelectSingleNode('a:extLst/a:ext/asvg:svgBlip',$ns)
                if(!$svg){throw 'PowerPoint 未保存原生 SVG 扩展'}
                $blip.SetAttribute('embed',$relationship,'rIdSvgFallback') | Out-Null
            }
            Update-PicturePart 'ppt/slides/_rels/slide1.xml.rels' {
                param($doc)
                $rel=$doc.DocumentElement.AppendChild($doc.CreateElement('Relationship',$doc.DocumentElement.NamespaceURI))
                $rel.SetAttribute('Id','rIdSvgFallback')
                $rel.SetAttribute('Type',"$relationship/image")
                $rel.SetAttribute('Target','../media/svg-fallback.png')
            }
        }
    }finally{$zip.Dispose()}
}
if($Placeholder){
    $deck=$app.Presentations.Open($sample,-1,0,0)
    try{
        $slide=$deck.Slides.Item(1)
        $shape=$slide.Shapes.Item('交付示意图')
        $geometry=[double[]]@($shape.Left,$shape.Top,$shape.Width,$shape.Height | ForEach-Object {$_ / 0.75})
        if($geometry[2] -le 0 -or $geometry[3] -le 0){throw 'PowerPoint 未解析图片占位符位置'}
        ConvertTo-Json -Compress -InputObject $geometry | Set-Content -LiteralPath (Join-Path $dir 'picture-frame.json') -Encoding utf8NoBOM
        $slide.Export((Join-Path $dir 'reference-1.png'),'PNG',960,$height)
    }finally{$deck.Close()}
}
if($Appearance -or $Tile){
    $deck=$app.Presentations.Open($sample,-1,0,0)
    try{ $deck.Slides.Item(1).Export((Join-Path $dir 'reference-1.png'),'PNG',960,$height) }
    finally{$deck.Close()}
    if($Appearance){Set-Content (Join-Path $dir 'picture-appearance') -Value ''}
}
$hash=(Get-FileHash -LiteralPath $sample).Hash
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$mode=if($Tile){'picture-tile'}elseif($Placeholder){'picture-placeholder'}elseif($FillPlaceholder){'fill-picture-placeholder'}elseif($Insert){'insert-picture'}elseif($Remove){'remove-object'}else{'picture'}
if($Svg){ Set-Content (Join-Path $dir 'vector-image') -Value '' }
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge $mode
if($LASTEXITCODE){throw '浏览器与 CLI 图片操作验收失败'}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收原件被写入'}
$state=$result | ConvertFrom-Json
$saved=Join-Path $state.work (Split-Path -Leaf $sample)

function Read-PackagePictures($file) {
    $zip=[IO.Compression.ZipFile]::OpenRead($file)
    try {
        foreach($entry in $zip.Entries | Where-Object FullName -like 'ppt/media/*'){
            $stream=$entry.Open()
            try{"$($entry.FullName) $((Get-FileHash -InputStream $stream).Hash)"} finally{$stream.Dispose()}
        }
    } finally{$zip.Dispose()}
}
if($Tile){
    $zip=[IO.Compression.ZipFile]::OpenRead($saved)
    try{
        $reader=[IO.StreamReader]::new($zip.GetEntry('ppt/slides/slide1.xml').Open())
        try{[xml]$xml=$reader.ReadToEnd()}finally{$reader.Dispose()}
        $fill=$xml.SelectSingleNode("//*[local-name()='pic']/*[local-name()='blipFill']")
        $savedTile=$fill.SelectSingleNode("*[local-name()='tile']")
        $crop=$fill.SelectSingleNode("*[local-name()='srcRect']")
        $alpha=$fill.SelectSingleNode(".//*[local-name()='alphaModFix']")
        if(($savedTile.sx,$savedTile.sy,$savedTile.tx,$savedTile.ty,$savedTile.algn,$savedTile.flip -join ',') -ne '36000,42000,95250,-38100,ctr,y' -or
            $fill.SelectSingleNode("*[local-name()='stretch']") -or $crop.l -ne '20000' -or $alpha.amt -ne '70000'){
            throw '保存后的平铺、裁切或不透明度与预期不同'
        }
    }finally{$zip.Dispose()}
    if(@(Compare-Object @(Read-PackagePictures $sample) @(Read-PackagePictures $saved)).Count){throw '平铺图片源字节发生变化'}
    $deck=$app.Presentations.Open($saved,-1,0,0)
    try{
        $slide=$deck.Slides.Item(1)
        $stretchSlide=$deck.Slides.Item(2)
        $croppedSlide=$deck.Slides.Item(3)
        if($slide.Shapes.Item('交付示意图').Type -ne 13 -or
            $stretchSlide.Shapes.Item('交付示意图').Type -ne 13 -or
            $croppedSlide.Shapes.Item('交付示意图').Type -ne 13){
            throw 'PowerPoint 未恢复所有测试图片'
        }
        $slide.Export((Join-Path $dir 'reference-1.png'),'PNG',960,$height)
        $stretchSlide.Export((Join-Path $dir 'reference-2.png'),'PNG',960,$height)
        $croppedSlide.Export((Join-Path $dir 'reference-3.png'),'PNG',960,$height)
    }finally{$deck.Close()}
    $result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $saved $dir $edge 'picture-tile-reopen'
    if($LASTEXITCODE){throw '保存后平铺图片视觉对照失败'}
    $result
    return
}
if($FillPlaceholder){
    $media=@(Read-PackagePictures $saved)
    if($media.Count -ne 1 -or ($media[0] -split ' ')[-1] -ne (Get-FileHash -LiteralPath $asset).Hash){throw '保存后图片字节不同或嵌入图片重复'}
    $zip=[IO.Compression.ZipFile]::OpenRead($saved)
    try{
        foreach($part in $zip.Entries | Where-Object FullName -match '^ppt/slides/[^/]+\.xml$'){
            $reader=[IO.StreamReader]::new($part.Open())
            try{[xml]$slideXml=$reader.ReadToEnd()}finally{$reader.Dispose()}
            $ns=[Xml.XmlNamespaceManager]::new($slideXml.NameTable)
            $ns.AddNamespace('p','http://schemas.openxmlformats.org/presentationml/2006/main')
            $ns.AddNamespace('a','http://schemas.openxmlformats.org/drawingml/2006/main')
            $pictures=$slideXml.SelectNodes('//p:pic[p:nvPicPr/p:nvPr/p:ph[@type="pic"]]',$ns)
            if($pictures.Count -ne 1 -or $pictures[0].SelectSingleNode('p:spPr/a:xfrm',$ns) -or $slideXml.SelectSingleNode('//p:sp/p:nvSpPr/p:nvPr/p:ph[@type="pic"]',$ns)){
                throw '空占位符应替换为唯一继承版式的原生图片'
            }
        }
    }finally{$zip.Dispose()}
    $deck=$app.Presentations.Open($saved,-1,0,0)
    try{
        if($deck.Slides.Count -ne 3){throw '新增页和复制页未保存'}
        foreach($n in 1..3){
            $page=$deck.Slides.Item($n)
            $picture=$page.Shapes | Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.ContainedType -eq 13} | Select-Object -First 1
            if(!$picture){throw 'PowerPoint 未识别到已填充图片占位符'}
            if($n -ne 3 -and $picture.ZOrderPosition -ne $pictureOrder){throw '填充时改变了槽位的叠放位置'}
            if($n -ne 3 -and $page.Shapes.Item('连接图片槽位').ConnectorFormat.BeginConnectedShape.Id -ne $picture.Id){throw '填入图片后原生连线失去目标'}
            if($n -eq 3 -and $picture.Name -ne '通过 CLI 填入图片'){throw 'CLI 名称未保存'}
            $frame=@($picture.Left,$picture.Top,$picture.Width,$picture.Height)
            for($i=0;$i -lt 4;$i++){
                if([Math]::Abs($frame[$i] - $state.frame[$i]*0.75) -gt 0.06){throw 'PowerPoint 重开后的图片位置不同'}
            }
        }
        $reference=Join-Path $state.work 'PowerPoint 重开填好的图片占位符.png'
        $deck.Slides.Item(1).Export($reference,'PNG',960,$height)
        [pscustomobject]@{work=$state.work;reference=$reference;pixels=$state.pixels}|ConvertTo-Json -Compress
    }finally{$deck.Close()}
    return
}
if($Insert){
    $media=@(Read-PackagePictures $saved)
    $assets=if($Svg){@($asset,$svgAlternate)}elseif($Metafile){@($asset,$metafileAlternate)}elseif($Gif){@($asset)}elseif($Bmp){@($asset,$bmpAlternate)}else{@($asset,(Join-Path $dir 'image.jpg'))}
    $expected=@($assets | ForEach-Object {(Get-FileHash -LiteralPath $_).Hash})
    $actual=@($media | ForEach-Object {($_ -split ' ')[-1]})
    if($media.Count -ne $expected.Count -or (Compare-Object $expected $actual)){throw '嵌入原图或复制页媒体复用失败'}
    if($Metafile -and (-not ($media -match '\.emf ') -or -not ($media -match '\.wmf '))){
        throw '新插入的图元文件未保留 EMF 和 WMF 格式'
    }
    if($Svg -and @($media -match '\.svg ').Count -ne 2){throw 'SVG 未按原格式嵌入'}
    if($Gif -and $media[0] -notmatch '^ppt/media/.+\.gif '){throw 'GIF 未以原格式写入演示文稿'}
    if($Bmp -and @($media | Where-Object {$_ -match '^ppt/media/.+\.bmp '}).Count -ne 2){throw 'BMP 未以原格式写入演示文稿'}
    $deck=$app.Presentations.Open($saved,-1,0,0)
    try {
        if($deck.Slides.Count -ne 3 -or $deck.Slides.Item(1).Shapes.Count -ne 1){throw '插入或复制改变了原页'}
        foreach($index in 2..3){
            $page=$deck.Slides.Item($index)
            if($page.Shapes.Count -ne 2){throw 'PowerPoint 没有读回两张图片'}
            foreach($n in 1..2){
                $model=$state.pictures[$n-1]
                $image=$page.Shapes.Item($n)
                $expectedType=if($Svg){28}else{13}
                if($image.Type -ne $expectedType -or $image.Name -ne $model.name){throw 'PowerPoint 未识别为嵌入图片'}
                foreach($prop in @(@('Left','x'),@('Top','y'),@('Width','w'),@('Height','h'))){
                    if([Math]::Abs($image.($prop[0])-[double]$model.($prop[1])*0.75) -gt 0.08){throw "PowerPoint 图片位置或比例不一致 $($prop[0])"}
                }
                if(($Bmp -or $Metafile -or $Svg) -and $n -eq 2 -and $image.PictureFormat.CropLeft -le 0){throw 'PowerPoint 没有读回 BMP 裁切'}
                if(($BmpRle -or $BmpBitfields) -and $index -eq 2){
                    $nativePng=Join-Path $state.work "PowerPoint BMP-$n.png"
                    $image.Export($nativePng,2)
                    $decoded=[Drawing.Bitmap]::new($nativePng)
                    try{
                        $points=@(@(0.12,0.14),@(0.86,0.14),@(0.12,0.85),@(0.86,0.85))
                        $colors=if($BmpBitfields){@('ffff0000','ff00ff00','ff0000ff','ffffff00')}else{@('ff6495ed','ff2e8b57','ffffa500','ffcd5c5c')}
                        for($point=0;$point -lt $points.Count;$point++){
                            $x,$y=$points[$point]
                            $color=$decoded.GetPixel([int]($x*$decoded.Width),[int]($y*$decoded.Height))
                            if($color.Name -ne $colors[$point]){throw "PowerPoint 重开后的 BMP 颜色不符：$($color.Name)"}
                        }
                    }finally{$decoded.Dispose()}
                }
            }
        }
        $formats=if($Svg){'画布与 CLI 插入 SVG、显式尺寸及 viewBox 尺寸'}elseif($Metafile){'画布与 CLI 插入 EMF 和 WMF、原生尺寸及裁切'}elseif($Gif){'画布和 CLI GIF、画布动画'}elseif($BmpRle){'画布和 CLI 的 RLE8/RLE4 BMP、DPI、裁切及原生颜色'}elseif($BmpBitfields){'画布和 CLI 的 16/32 位位域 BMP、DPI、裁切及原生颜色'}elseif($Bmp){'画布和 CLI BMP、DPI 尺寸及裁切'}else{'画布 PNG、CLI JPEG'}
        "$saved 已验证$formats、原图哈希、复制复用和 PowerPoint 原格式重开。"
    } finally {$deck.Close()}
    return
}
$before=@(Read-PackagePictures $sample)
$after=@(Read-PackagePictures $saved)
$mediaCount=if($SvgFallback){2}else{1}
if($before.Count -ne $mediaCount -or ($before -join ',') -ne ($after -join ',')){throw '保存后嵌入媒体不是同一份内容'}
if($Metafile -and $after[0] -notmatch "\.$Metafile "){throw '保存时改写了原始图元文件格式'}
if($SvgFallback -and (-not ($after -match '\.svg ') -or -not ($after -match '\.png '))){throw '缺少原生 SVG 或 PNG 回退图片'}
if($Placeholder){
    $zip=[IO.Compression.ZipFile]::OpenRead($saved)
    try{
        $reader=[IO.StreamReader]::new($zip.GetEntry('ppt/slides/slide1.xml').Open())
        try{[xml]$slideXml=$reader.ReadToEnd()}finally{$reader.Dispose()}
        $ns=[Xml.XmlNamespaceManager]::new($slideXml.NameTable)
        $ns.AddNamespace('p','http://schemas.openxmlformats.org/presentationml/2006/main')
        $ns.AddNamespace('a','http://schemas.openxmlformats.org/drawingml/2006/main')
        $picture=$slideXml.SelectSingleNode('//p:pic',$ns)
        $slot=$picture.SelectSingleNode('p:nvPicPr/p:nvPr/p:ph[@type="pic"]',$ns)
        if(!$slot -or $slot.idx -ne $state.index -or $picture.SelectSingleNode('p:spPr/a:xfrm',$ns)){
            throw '保存时破坏了原生图片占位符继承'
        }
        $crop=$picture.SelectSingleNode('p:blipFill/a:srcRect',$ns)
        if(($crop.l,$crop.t,$crop.r,$crop.b -join ',') -ne '10000,5000,20000,15000'){throw '原生图片裁切不一致'}
    } finally {$zip.Dispose()}
    $deck=$app.Presentations.Open($saved,-1,0,0)
    try{
        $slide=$deck.Slides.Item(1)
        $shape=$slide.Shapes.Item('交付示意图')
        $actual=@($shape.Left,$shape.Top,$shape.Width,$shape.Height)
        for($i=0;$i -lt 4;$i++){
            if([Math]::Abs($actual[$i] - $geometry[$i]*0.75) -gt 0.06){throw 'PowerPoint 重开后的图片槽位不同'}
        }
        $reference=Join-Path $state.work 'PowerPoint 图片占位符保存重开.png'
        $slide.Export($reference,'PNG',960,$height)
        $expectedImage=[System.Drawing.Bitmap]::new($reference)
        $actualImage=[System.Drawing.Bitmap]::new((Join-Path $state.work '图片占位符保存重开.png'))
        try{
            foreach($x in @(0.2,0.7)){
                foreach($y in @(0.2,0.7)){
                    $fx=($shape.Left+$x*$shape.Width)/$deck.PageSetup.SlideWidth
                    $fy=($shape.Top+$y*$shape.Height)/$deck.PageSetup.SlideHeight
                    $expected=$expectedImage.GetPixel([int]($fx*$expectedImage.Width),[int]($fy*$expectedImage.Height))
                    $actual=$actualImage.GetPixel([int]($fx*$actualImage.Width),[int]($fy*$actualImage.Height))
                    foreach($channel in 'R','G','B'){
                        if([Math]::Abs([int]$actual.$channel-[int]$expected.$channel) -gt 5){throw '保存重开后的裁切像素不同'}
                    }
                }
            }
        }finally{$actualImage.Dispose();$expectedImage.Dispose()}
        [pscustomobject]@{work=$state.work;reference=$reference;pixels=$state.pixels}|ConvertTo-Json -Compress
    }finally{$deck.Close()}
    return
}
if($Remove){
    $deck=$app.Presentations.Open($saved,-1,0,0)
    try {
        if($deck.Slides.Count -ne 2 -or $deck.Slides.Item(2).Shapes.Count -ne 0){throw '删除后的复制页仍然有对象'}
        $first=$deck.Slides.Item(1)
        if($first.Shapes.Count -ne 2 -or $first.Shapes.Item('交付示意图').Type -ne 13 -or $first.Shapes.Item(2).TextFrame.TextRange.Text -ne '图片进度'){throw '删除误伤了原页的图片或文字'}
        "$saved 已验证删除文本框和图片、PowerPoint 重开及跨页共享媒体的 SHA256。"
    } finally {$deck.Close()}
    return
}
$nativeCrops=@()
$zip=[IO.Compression.ZipFile]::OpenRead($saved)
try {
    foreach($entry in $zip.Entries | Where-Object FullName -match '^ppt/slides/slide[^/]+\.xml$'){
        $reader=[IO.StreamReader]::new($entry.Open())
        try{[xml]$xml=$reader.ReadToEnd()} finally{$reader.Dispose()}
        $rect=$xml.SelectSingleNode("//*[local-name()='srcRect']")
        $nativeCrops+=($rect.l,$rect.t,$rect.r,$rect.b -join ',')
        if($Mask){
            $geometry=$xml.SelectSingleNode("//*[local-name()='pic']/*[local-name()='spPr']/*[local-name()='prstGeom']")
            if($geometry.prst -ne $savedMask){throw '保存或复制改变了图片的原生轮廓'}
            if($AdjustMask){
                $guide=$geometry.SelectSingleNode(".//*[local-name()='gd' and @name='adj']")
                if($guide.fmla -ne 'val 20533'){throw '保存包没有写入准确的原生圆角调整值'}
            }
        }
        if($Appearance){
            $inset=$xml.SelectSingleNode("//*[local-name()='fillRect']")
            $alpha=$xml.SelectSingleNode("//*[local-name()='alphaModFix']")
            if(($inset.l,$inset.t,$inset.r,$inset.b -join ',') -ne '10000,7000,-5000,15000' -or $alpha.amt -ne '62500'){
                throw '图片填充区域或透明度在保存与复制时改变'
            }
        }
        if($SvgFallback){
            $ns=[Xml.XmlNamespaceManager]::new($xml.NameTable)
            $ns.AddNamespace('a','http://schemas.openxmlformats.org/drawingml/2006/main')
            $ns.AddNamespace('asvg','http://schemas.microsoft.com/office/drawing/2016/SVG/main')
            $blip=$xml.SelectSingleNode('//a:blip[a:extLst/a:ext/asvg:svgBlip]',$ns)
            if(!$blip){throw '保存或复制破坏了原生 SVG 扩展关系'}
        }
    }
} finally{$zip.Dispose()}
if($nativeCrops -notcontains '20000,10000,15000,5000' -or $nativeCrops -notcontains '0,0,25000,0'){throw '原页或复制页的原生裁切值不正确'}

$deck=$app.Presentations.Open($saved,-1,0,0)
try {
    if($deck.Slides.Count -ne 2){throw '图片页复制失败'}
    $first=$deck.Slides.Item(1).Shapes.Item('交付示意图')
    $copy=$deck.Slides.Item(2).Shapes.Item('交付示意图')
    foreach($prop in @(@('Left','x'),@('Top','y'),@('Width','w'),@('Height','h'))){
        $expected=[double]$state.picture.($prop[1])*0.75
        if([Math]::Abs($first.($prop[0])-$expected) -gt 0.08 -or [Math]::Abs($copy.($prop[0])-$expected) -gt 0.08){throw "PowerPoint 几何与草稿不一致 $($prop[0])"}
    }
    if($first.PictureFormat.CropLeft -le 0 -or $first.PictureFormat.CropTop -le 0 -or [Math]::Abs($copy.PictureFormat.CropLeft) -gt 0.05 -or $copy.PictureFormat.CropRight -le 0){throw 'PowerPoint 裁切读回失败'}
    if($Mask){
        $expectedShape=@{ellipse=9;roundRect=5;triangle=7}[$savedMask]
        if($first.AutoShapeType -ne $expectedShape -or $copy.AutoShapeType -ne $expectedShape){
            throw 'PowerPoint 重开后未识别图片轮廓'
        }
        $expectedAdjustment=if($AdjustMask){0.20533}else{0.3}
        if($savedMask -eq 'roundRect' -and ([Math]::Abs($first.Adjustments.Item(1)-$expectedAdjustment) -gt 0.001 -or
            [Math]::Abs($copy.Adjustments.Item(1)-$expectedAdjustment) -gt 0.001)){
            throw 'PowerPoint 重开后的图片圆角调整值不符'
        }
    }
    $reference=Join-Path $state.work 'PowerPoint 保存重开.png'
    $scale=960/$deck.PageSetup.SlideWidth
    $deck.Slides.Item(1).Export($reference,'PNG',960,[int][Math]::Round($deck.PageSetup.SlideHeight*$scale))
    $expectedImage=[System.Drawing.Bitmap]::new($reference)
    $actualImage=[System.Drawing.Bitmap]::new((Join-Path $state.work '裁切图片.png'))
    try {
        foreach($x in @(0.38,0.60)){
            foreach($y in @(0.39,0.56)){
                $expected=$expectedImage.GetPixel([int](($first.Left+$x*$first.Width)*$scale),[int](($first.Top+$y*$first.Height)*$scale))
                $actual=$actualImage.GetPixel([int]($actualImage.Width*$x),[int]($actualImage.Height*$y))
                foreach($channel in 'R','G','B'){
                    if([Math]::Abs([int]$actual.$channel-[int]$expected.$channel) -gt 4){throw "画布裁切像素与 PowerPoint 不一致 ($x,$y)"}
                }
            }
        }
        # 采样色块内部的色值，再定位边缘，避免把两种插值方式混作裁切偏差。
        foreach($axis in 'x','y'){
            $screenEdge=$nativeEdge=$null
            foreach($step in 350..650){
                $fraction=$step/1000.0
                $x=if($axis -eq 'x'){$fraction}else{0.38}
                $y=if($axis -eq 'y'){$fraction}else{0.39}
                $expected=$expectedImage.GetPixel([int](($first.Left+$x*$first.Width)*$scale),[int](($first.Top+$y*$first.Height)*$scale))
                $actual=$actualImage.GetPixel([int]($actualImage.Width*$x),[int]($actualImage.Height*$y))
                $channel=if($axis -eq 'x'){'G'}else{'R'}
                if($null -eq $screenEdge -and $actual.B -lt $actual.$channel){$screenEdge=$fraction}
                if($null -eq $nativeEdge -and $expected.B -lt $expected.$channel){$nativeEdge=$fraction}
            }
            $extent=if($axis -eq 'x'){$first.Width}else{$first.Height}
            if($null -eq $screenEdge -or $null -eq $nativeEdge -or [Math]::Abs($screenEdge-$nativeEdge)*$extent*$scale -gt 2){
                throw "画布裁切边界与 PowerPoint 不一致 ($axis, $screenEdge, $nativeEdge)"
            }
        }
    } finally{$actualImage.Dispose();$expectedImage.Dispose()}
    "$saved 已独立验证页面位置、宽高、裁切、裁切边界像素及共享图片，嵌入媒体的 SHA256 一致。"
} finally{$deck.Close()}
