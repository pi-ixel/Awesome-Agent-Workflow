param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$CrossMaster,[switch]$Appearance,[switch]$Gradient,[switch]$Picture,[switch]$Tile,[switch]$Pattern,[switch]$Edges,[switch]$PageBackground,[switch]$GradientOverlay)
$ErrorActionPreference='Stop'
$selected=@($CrossMaster,$Appearance,$Gradient,$Picture,$Tile,$Pattern,$Edges,$PageBackground,$GradientOverlay)|Where-Object {$_}
if(@($selected).Count -gt 1){throw '请单独运行每个版式验收用例'}
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample=Join-Path $dir '版式对照.pptx'
if($GradientOverlay){
    $cases=@(
        @{Blend='over'; From=20000; To=80000},
        @{Blend='mult'; From=20000; To=80000},
        @{Blend='screen'; From=20000; To=80000},
        @{Blend='over'; From=50000; To=50000},
        @{Blend='mult'; From=100000; To=100000},
        @{Blend='screen'; From=100000; To=100000},
        @{Blend='over'; From=20000; To=80000; GradientBase=$true},
        @{Blend='over'; From=20000; To=80000; PictureBase='stretch'},
        @{Blend='over'; From=20000; To=80000; PictureBase='tile'}
    )
    Add-Type -AssemblyName System.Drawing
    $imagePath=Join-Path $dir '图片混色底图.png'
    $image=[Drawing.Bitmap]::new(256,144)
    $image.SetResolution(144,144)
    $graphics=[Drawing.Graphics]::FromImage($image)
    try {
        $colors=@('#225599','#D68639','#479467','#A36C9D')
        for($i=0;$i -lt $colors.Length;$i++){
            $brush=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml($colors[$i]))
            try {$graphics.FillRectangle($brush,128*($i%2),72*[Math]::Floor($i/2),128,72)}
            finally {$brush.Dispose()}
        }
        $image.Save($imagePath,[Drawing.Imaging.ImageFormat]::Png)
    } finally {$graphics.Dispose();$image.Dispose()}
    $app=New-Object -ComObject PowerPoint.Application
    $deck=$app.Presentations.Add(0)
    try {
        foreach($index in 1..$cases.Count){
            $page=$deck.Slides.Add($index,12)
            $pictureMode=$cases[$index-1].PictureBase
            if($pictureMode){
                $page.FollowMasterBackground=0
                if($pictureMode -eq 'tile'){$page.Background.Fill.UserTextured($imagePath)}
                else{$page.Background.Fill.UserPicture($imagePath)}
            }
        }
        $deck.SaveAs($sample,24)
    } finally { $deck.Close() }
    $zip=[IO.Compression.ZipFile]::Open($sample,[IO.Compression.ZipArchiveMode]::Update)
    try {
        foreach($index in 1..$cases.Count){
            $case=$cases[$index-1]
            $entry=$zip.GetEntry("ppt/slides/slide$index.xml")
            $reader=[IO.StreamReader]::new($entry.Open())
            try {$xml=$reader.ReadToEnd()} finally {$reader.Dispose()}
            if(!$xml.Contains('<p:cSld>')){throw '验收页缺少幻灯片内容'}
            $base=if($case.GradientBase){
                '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="225599"/></a:gs><a:gs pos="100000"><a:srgbClr val="DD8833"/></a:gs></a:gsLst><a:lin ang="5400000" scaled="0"/></a:gradFill>'
            }else{
                '<a:solidFill><a:srgbClr val="225599"/></a:solidFill>'
            }
            $overlay='<a:fillOverlay blend="{0}"><a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="DD5533"><a:alpha val="{1}"/></a:srgbClr></a:gs><a:gs pos="100000"><a:srgbClr val="4499EE"><a:alpha val="{2}"/></a:srgbClr></a:gs></a:gsLst><a:lin ang="0" scaled="0"/></a:gradFill></a:fillOverlay>' -f $case.Blend,$case.From,$case.To
            if($case.PictureBase){
                $before='<a:effectLst/></p:bgPr>'
                if(!$xml.Contains($before)){throw '图片背景缺少可插入的特效列表'}
                $xml=$xml.Replace($before,"<a:effectLst>$overlay</a:effectLst></p:bgPr>")
                $crop='<a:srcRect l="10000" t="15000" r="5000" b="5000"/>'
                $xml=$xml.Replace('<a:stretch>',"$crop<a:stretch>").Replace('<a:tile ',"$crop<a:tile ")
            }else{
                $xml=$xml.Replace('<p:cSld>',"<p:cSld><p:bg><p:bgPr>$base<a:effectLst>$overlay</a:effectLst></p:bgPr></p:bg>")
            }
            $bytes=[Text.Encoding]::UTF8.GetBytes($xml)
            $stream=$entry.Open()
            try {$stream.SetLength(0);$stream.Write($bytes,0,$bytes.Length)} finally {$stream.Dispose()}
        }
    } finally {$zip.Dispose()}
    $before=(Get-FileHash -LiteralPath $sample).Hash
    $deck=$app.Presentations.Open($sample,-1,0,0)
    try {
        foreach($index in 1..$cases.Count){
            $deck.Slides.Item($index).Export((Join-Path $dir "PowerPoint-$index.png"),'PNG',960,540)
        }
    } finally {$deck.Close()}
    $edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
    $result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge background-gradient-overlay
    if($LASTEXITCODE){throw '渐变混色交互验收失败'}
    $result=$result|ConvertFrom-Json
    if((Get-FileHash -LiteralPath $sample).Hash -ne $before){throw '原件被改写'}
    Add-Type -AssemblyName System.Drawing
    function PixelDelta($left,$right){
        [Math]::Max([Math]::Abs([int]$left.R-[int]$right.R),
            [Math]::Max([Math]::Abs([int]$left.G-[int]$right.G),[Math]::Abs([int]$left.B-[int]$right.B)))
    }
    $samples=0
    $deltas=foreach($index in 1..$cases.Count){
        $a=[Drawing.Bitmap]::new($result.pictures[$index-1])
        $b=[Drawing.Bitmap]::new((Join-Path $dir "PowerPoint-$index.png"))
        try {
            $max=0
            $pictureMode=$cases[$index-1].PictureBase
            $columns=if($pictureMode){28}else{10}
            $rows=if($pictureMode){24}else{0}
            $ys=if($rows){1..23|ForEach-Object {$_/$rows}}else{1..5|ForEach-Object {$_*0.15}}
            $accepted=0
            foreach($column in 1..($columns-1)){
                $x=$column/$columns
                foreach($y in $ys){
                    $pixel=$a.GetPixel([int]($a.Width*$x),[int]($a.Height*$y))
                    $reference=$b.GetPixel([int]($b.Width*$x),[int]($b.Height*$y))
                    if($pictureMode){
                        # 取色块内部，避免缩放插值在图片接缝造成的单点偏差。
                        $nearBoundary=$false
                        foreach($offset in @(@(0.008,0),@(-0.008,0),@(0,0.008),@(0,-0.008))){
                            $nx=$x+$offset[0];$ny=$y+$offset[1]
                            if((PixelDelta $pixel $a.GetPixel([int]($a.Width*$nx),[int]($a.Height*$ny))) -gt 18 -or
                                (PixelDelta $reference $b.GetPixel([int]($b.Width*$nx),[int]($b.Height*$ny))) -gt 18){
                                $nearBoundary=$true
                                break
                            }
                        }
                        if($nearBoundary){continue}
                    }
                    $max=[Math]::Max($max,(PixelDelta $pixel $reference))
                    $accepted++
                }
            }
            if($pictureMode -and $accepted -lt 250){throw "图片背景内部采样不足：$accepted"}
            $samples+=$accepted
            $max
        } finally {$a.Dispose();$b.Dispose()}
    }
    foreach($index in 0..($cases.Count-1)){
        # 双渐变在叠加的明暗分界处对底色插值误差更敏感。
        $limit=if($cases[$index].GradientBase){16}else{6}
        if($deltas[$index] -gt $limit){throw "渐变混色像素偏差超出范围：$deltas"}
    }
    $edited=Join-Path $result.work (Split-Path -Leaf $sample)
    $originalZip=[IO.Compression.ZipFile]::OpenRead($sample)
    try {
        $editedZip=[IO.Compression.ZipFile]::OpenRead($edited)
        try {
            $assets=@($originalZip.Entries.Where({$_.FullName -match '^ppt/(media/|slides/_rels/slide(8|9)\.xml\.rels$)'}))
            if(!$assets.Count){throw '找不到原生图片关系'}
            foreach($asset in $assets){
                $written=$editedZip.GetEntry($asset.FullName)
                if(!$written){throw "保存后缺少图片资源 $($asset.FullName)"}
                $beforeStream=$asset.Open()
                try {$beforeHash=(Get-FileHash -InputStream $beforeStream).Hash} finally {$beforeStream.Dispose()}
                $afterStream=$written.Open()
                try {$afterHash=(Get-FileHash -InputStream $afterStream).Hash} finally {$afterStream.Dispose()}
                if($afterHash -ne $beforeHash){throw "保存改变了图片资源 $($asset.FullName)"}
            }
        } finally {$editedZip.Dispose()}
    } finally {$originalZip.Dispose()}
    $copy=Join-Path $dir '渐变混色重存.pptx'
    $deck=$app.Presentations.Open($edited,-1,0,0)
    try {$deck.SaveCopyAs($copy,24)} finally {$deck.Close()}
    $zip=[IO.Compression.ZipFile]::OpenRead($copy)
    try {
        $reader=[IO.StreamReader]::new($zip.GetEntry('ppt/slides/slide1.xml').Open())
        try {[xml]$page=$reader.ReadToEnd()} finally {$reader.Dispose()}
        $overlay=$page.sld.cSld.bg.bgPr.effectLst.fillOverlay
        if($overlay.blend -ne 'screen' -or $overlay.gradFill.lin.ang -ne '5400000' -or
            $overlay.gradFill.gsLst.gs[0].srgbClr.val -ne 'FF5500'){throw 'PowerPoint 重存后的混色不符'}
        $reader=[IO.StreamReader]::new($zip.GetEntry('ppt/slides/slide9.xml').Open())
        try {[xml]$page=$reader.ReadToEnd()} finally {$reader.Dispose()}
        $background=$page.sld.cSld.bg.bgPr
        if($background.effectLst.fillOverlay.blend -ne 'mult' -or
            $background.blipFill.srcRect.l -ne '10000' -or $null -eq $background.blipFill.tile){
            throw 'PowerPoint 重存后的图片裁切、平铺或混色不符'
        }
    } finally {$zip.Dispose()}
    [pscustomobject]@{OutputDirectory=$dir;Saved=$edited;Resaved=$copy;MaxChannelDeltas=$deltas;Samples=$samples;OriginalUnchanged=$true}|ConvertTo-Json -Compress
    return
}
if($Picture -or $Tile -or $PageBackground){
    Add-Type -AssemblyName System.Drawing
    foreach($name in @('母版原图','替换背景')){
        $bitmap=[Drawing.Bitmap]::new(256,144)
        if($Tile){$bitmap.SetResolution(144,144)}
        $graphics=[Drawing.Graphics]::FromImage($bitmap)
        $colors=if($name -eq '母版原图'){@('#234891','#C66240','#3A8A52','#945E9E')}else{@('#16537A','#F5AB55','#5A9876','#523A75')}
        try {
            for($i=0;$i -lt 4;$i++){
                $brush=[Drawing.SolidBrush]::new([Drawing.ColorTranslator]::FromHtml($colors[$i]))
                try {$graphics.FillRectangle($brush,128*($i%2),72*[Math]::Floor($i/2),128,72)}
                finally {$brush.Dispose()}
            }
            $bitmap.Save((Join-Path $dir "$name.png"),[Drawing.Imaging.ImageFormat]::Png)
        } finally {$graphics.Dispose();$bitmap.Dispose()}
    }
}
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    if($Tile){$deck.SlideMaster.Background.Fill.UserTextured((Join-Path $dir '母版原图.png'))}
    if($Picture){$deck.SlideMaster.Background.Fill.UserPicture((Join-Path $dir '母版原图.png'))}
    if($Pattern){
        $fill=$deck.SlideMaster.Background.Fill
        $fill.Patterned(49)
        $fill.ForeColor.RGB=0x875A31
        $fill.BackColor.RGB=0xAAEEEE
    }
    if($Edges){
        $fill=$deck.SlideMaster.Background.Fill
        $fill.Solid()
        $fill.ForeColor.RGB=0x875A31
    }
    if($Gradient){
        $fill=$deck.SlideMaster.Background.Fill
        $fill.ForeColor.RGB=0x955A31
        $fill.BackColor.RGB=0xE3C7A3
        $fill.TwoColorGradient(1,1)
    }
    $designs=$deck.SlideMaster.CustomLayouts
    $space=$designs.Add($designs.Count+1)
    $space.Name='交付概览'
    $space.FollowMasterBackground=0
    $space.Background.Fill.Solid()
    $space.Background.Fill.ForeColor.RGB=0xD5EADB
    $reviewLayouts=$designs
    if($CrossMaster){
        $secondDesign=$deck.Designs.Add('评审母版',$deck.Designs.Count+1)
        $secondDesign.SlideMaster.Theme.ThemeColorScheme.Colors(5).RGB=0x337722
        $reviewLayouts=$secondDesign.SlideMaster.CustomLayouts
    }
    $review=$reviewLayouts.Add($reviewLayouts.Count+1)
    $review.Name='评审版式'
    $review.FollowMasterBackground=0
    $review.Background.Fill.Solid()
    $review.Background.Fill.ForeColor.RGB=0xDDE8FC
    $page=$deck.Slides.AddSlide(1,$space)
    $page.FollowMasterBackground=-1
    $box=$page.Shapes.AddTextbox(1,72,110,450,44)
    $box.Name='评审说明'
    $box.TextFrame.TextRange.Text='评审内容 · 原有文本'
    $box.TextFrame.TextRange.Font.Size=24
    $page.NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text='保留演讲者备注'
    $second=$deck.Slides.AddSlide(2,$space)
    $second.FollowMasterBackground=0
    $second.Background.Fill.Solid()
    $second.Background.Fill.ForeColor.RGB=0xCEDCF0
    if($Appearance -or $Gradient -or $Picture -or $Tile -or $Pattern -or $Edges){
        $review.FollowMasterBackground=-1
        $third=$deck.Slides.AddSlide(3,$review)
        $third.FollowMasterBackground=-1
    }elseif($CrossMaster){$deck.Slides.AddSlide(3,$review)|Out-Null}
    $deck.SaveAs($sample,24)
    $height=[int][Math]::Round(1280*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
    $page.Export((Join-Path $dir 'reference-1.png'),'PNG',1280,$height)
    $second.Export((Join-Path $dir 'reference-2.png'),'PNG',1280,$height)
    if($Gradient -or $Picture -or $Tile){$third.Export((Join-Path $dir 'reference-3.png'),'PNG',1280,$height)}
} finally {$deck.Close()}

if($Edges){
    $archive=[IO.Compression.ZipFile]::Open($sample,[IO.Compression.ZipArchiveMode]::Update)
    try {
        $found=$false
        foreach($entry in $archive.Entries.Where({$_.FullName -match '^ppt/slideLayouts/slideLayout\d+\.xml$'})){
            $reader=[IO.StreamReader]::new($entry.Open())
            try {$xml=$reader.ReadToEnd()} finally {$reader.Dispose()}
            if($xml -notmatch '<p:cSld name="交付概览"'){continue}
            $before='<a:effectLst/></p:bgPr>'
            if(!$xml.Contains($before)){throw '版式缺少可插入混色的背景特效列表'}
            $overlay='<a:fillOverlay blend="mult"><a:solidFill><a:srgbClr val="BD128C"><a:alpha val="50000"/></a:srgbClr></a:solidFill></a:fillOverlay>'
            $stream=$entry.Open()
            try {
                $stream.SetLength(0)
                $bytes=[Text.Encoding]::UTF8.GetBytes($xml.Replace($before,"<a:effectLst>$overlay</a:effectLst></p:bgPr>"))
                $stream.Write($bytes,0,$bytes.Length)
            } finally {$stream.Dispose()}
            $found=$true
            break
        }
        if(!$found){throw '找不到混色验收版式'}
    } finally {$archive.Dispose()}
}

$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$hash=(Get-FileHash -LiteralPath $sample).Hash
$mode=if($PageBackground){'page-background'}elseif($Edges){'layout-edges'}elseif($Pattern){'layout-pattern'}elseif($Tile){'layout-tile'}elseif($Picture){'layout-picture'}elseif($Gradient){'layout-gradient'}elseif($Appearance){'layout-appearance'}else{'layouts'}
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge $mode
if($LASTEXITCODE){throw '版式交互验收失败'}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '原件被改写'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $sample)

function Read-PartHashes([string]$Path){
    $archive=[IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $hashes=@{}
        foreach($entry in $archive.Entries){
            $stream=$entry.Open()
            try {$hashes[$entry.FullName]=(Get-FileHash -InputStream $stream).Hash}
            finally {$stream.Dispose()}
        }
        $hashes
    } finally {$archive.Dispose()}
}
$sourceParts=Read-PartHashes $sample
$savedParts=Read-PartHashes $edited
$changed=@($sourceParts.Keys|Where-Object {$sourceParts[$_] -ne $savedParts[$_]}|Sort-Object)
if($PageBackground){
    if ($changed | Where-Object {$_ -notmatch '^ppt/slides/(_rels/)?slide[12]\.xml(\.rels)?$' -and $_ -ne '[Content_Types].xml'}) {
        throw "本页背景保存改动了无关部件 $changed"
    }
    $saved=$app.Presentations.Open($edited,-1,0,0)
    try {
        $first=$saved.Slides.Item(1)
        $second=$saved.Slides.Item(2)
        if($first.FollowMasterBackground -ne 0 -or $first.Background.Fill.Type -ne 3 -or
           $second.FollowMasterBackground -ne 0 -or $second.Background.Fill.Type -ne 6 -or
           $first.Shapes.Item('评审说明').TextFrame.TextRange.Text -ne '评审内容 · 原有文本' -or
           $first.NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text.Trim() -ne '保留演讲者备注') {
            throw 'PowerPoint 未读回本页背景、正文或备注'
        }
        foreach($index in 1..2){$saved.Slides.Item($index).Export((Join-Path $dir "PowerPoint-本页背景-$index.png"),'PNG',1280,$height)}
    } finally {$saved.Close()}
    $colorDeltas=foreach($index in 1..2){
        $actual=[Drawing.Bitmap]::new($result.pictures[$index - 1])
        $reference=[Drawing.Bitmap]::new((Join-Path $dir "PowerPoint-本页背景-$index.png"))
        $max=0
        try {
            foreach($x in @(0.08,0.2,0.35,0.65,0.8,0.92)){
                foreach($y in @(0.08,0.58,0.73,0.92)){
                    $a=$actual.GetPixel([Math]::Floor($x*$actual.Width),[Math]::Floor($y*$actual.Height))
                    $b=$reference.GetPixel([Math]::Floor($x*$reference.Width),[Math]::Floor($y*$reference.Height))
                    $max=[Math]::Max($max,[Math]::Max([Math]::Abs($a.R-$b.R),[Math]::Max([Math]::Abs($a.G-$b.G),[Math]::Abs($a.B-$b.B))))
                }
            }
        } finally {$actual.Dispose();$reference.Dispose()}
        if($max -gt 8){throw "第 $index 页背景与 PowerPoint 的最大色差为 $max"}
        $max
    }
    [pscustomobject]@{OutputDirectory=$dir;Changes=$changed;PowerPointReopened=$true;OriginalUnchanged=$true;MaxColorDeltas=$colorDeltas;Result=$result}|ConvertTo-Json -Depth 5
    return
}
if($Edges){
    if(($changed -join ',') -ne ((@($result.masterPart,$result.layoutPart)|Sort-Object) -join ',')){throw "背景半径修改了其他部件 $changed"}
    $archive=[IO.Compression.ZipFile]::OpenRead($edited)
    try {
        foreach($item in @(@($result.layoutPart,'152400','95250'),@($result.masterPart,'88900','0'))){
            $reader=[IO.StreamReader]::new($archive.GetEntry($item[0]).Open())
            try {[xml]$doc=$reader.ReadToEnd()} finally {$reader.Dispose()}
            $effects=$doc.DocumentElement.cSld.bg.bgPr.effectLst
            if([int]$effects.blur.rad -ne [int]$item[1] -or [int]$effects.softEdge.rad -ne [int]$item[2]){throw "背景半径保存不符 $($item[0])"}
            $shadow=$effects.innerShdw
            if($item[0] -eq $result.layoutPart){
                if($shadow.blurRad -ne '114300' -or $shadow.dist -ne '76200' -or $shadow.dir -ne '8100000' -or
                    $shadow.srgbClr.val -ne '15317D' -or $shadow.srgbClr.alpha.val -ne '65000'){throw '内阴影原生参数保存不符'}
                if($effects.fillOverlay.blend -ne 'over' -or $effects.fillOverlay.solidFill.srgbClr.val -ne 'A05280' -or
                    $effects.fillOverlay.solidFill.srgbClr.alpha.val -ne '60000'){throw '背景混色原生参数不符'}
                if(($effects.ChildNodes.LocalName -join ',') -ne 'blur,fillOverlay,innerShdw,softEdge'){throw '背景特效顺序不符'}
            }elseif($shadow -or $effects.fillOverlay){throw '母版内阴影或混色没有清除'}
        }
    } finally {$archive.Dispose()}
    $saved=$app.Presentations.Open($edited,-1,0,0)
    try {
        foreach($index in 1..3){$saved.Slides.Item($index).Export((Join-Path $dir "PowerPoint-背景特效-$index.png"),'PNG',1280,$height)}
    } finally {$saved.Close()}
    Add-Type -AssemblyName System.Drawing
    $actual=[Drawing.Bitmap]::new($result.canvas)
    $reference=[Drawing.Bitmap]::new((Join-Path $dir 'PowerPoint-背景特效-1.png'))
    $maxDelta=0
    $points=@(0,1,2,4,6,8,12,16,24,36,60)
    try {
        if($actual.Width -ne $reference.Width -or $actual.Height -ne $reference.Height){throw '背景特效截图尺寸不符'}
        $xs=$points+@([int]($actual.Width/2))+@($points|ForEach-Object {$actual.Width-1-$_})
        $ys=$points+@([int]($actual.Height/2))+@($points|ForEach-Object {$actual.Height-1-$_})
        foreach($x in $xs){
            foreach($y in $ys){
                $a=$actual.GetPixel($x,$y)
                $b=$reference.GetPixel($x,$y)
                $delta=[Math]::Max([Math]::Abs($a.R-$b.R),[Math]::Max([Math]::Abs($a.G-$b.G),[Math]::Abs($a.B-$b.B)))
                $maxDelta=[Math]::Max($maxDelta,$delta)
                if($delta -gt 12){throw "组合背景特效像素 $x,$y 与 PowerPoint 的通道差为 $delta"}
            }
        }
    } finally {$actual.Dispose();$reference.Dispose()}
    [pscustomobject]@{OutputDirectory=$dir;Changes=$changed;PowerPointReopened=$true;OriginalUnchanged=$true;MaxColorDelta=$maxDelta;Samples=$xs.Count*$ys.Count;Result=$result}|ConvertTo-Json -Depth 5
    return
}
if($Pattern){
    if(($changed -join ',') -ne ((@($result.masterPart,$result.layoutPart)|Sort-Object) -join ',')){throw "图案保存改动了其他部件 $changed"}
    $saved=$app.Presentations.Open($edited,-1,0,0)
    try {
        $master=$saved.SlideMaster.Background.Fill
        $layout=$saved.Slides.Item(1).CustomLayout.Background.Fill
        if($master.Type -ne 2 -or $master.ForeColor.RGB -ne 0x7F593D -or $master.BackColor.RGB -ne 0xE4E6F2 -or
            $layout.Type -ne 2 -or $layout.ForeColor.RGB -ne 0x336699 -or $layout.BackColor.RGB -ne 0xEADDCC -or
            $saved.Slides.Item(2).Background.Fill.ForeColor.RGB -ne 0xCEDCF0){throw 'PowerPoint 读回的图案或颜色不符'}
        $saved.Slides.Item(1).Export((Join-Path $dir 'PowerPoint-图案背景.png'),'PNG',1280,$height)
    } finally {$saved.Close()}
    [pscustomobject]@{OutputDirectory=$dir;Changes=$changed;PowerPointReopened=$true;OriginalUnchanged=$true;Result=$result}|ConvertTo-Json -Depth 5
    return
}
if($Picture -or $Tile){
    $relationshipParts=foreach($part in @($result.layoutPart,$result.masterPart)){
        $folder,$name=$part -split '/(?=[^/]+$)'
        "$folder/_rels/$name.rels"
    }
    $expected=@($result.layoutPart,$result.masterPart)+$relationshipParts|Sort-Object
    $asset=@($savedParts.Keys|Where-Object {!$sourceParts.ContainsKey($_)})
    $imageHash=(Get-FileHash -LiteralPath (Join-Path $dir '替换背景.png')).Hash
    if(($changed -join ',') -ne ($expected -join ',') -or $asset.Length -ne 1 -or
        $asset[0] -notlike 'ppt/media/aaw-*.png' -or $savedParts[$asset[0]] -ne $imageHash){
        throw "图片背景修改了无关部件或重复嵌入图片：$changed | $asset"
    }
    $saved=$app.Presentations.Open($edited,-1,0,0)
    try {
        $first=$saved.Slides.Item(1)
        $fillType=if($Tile){4}else{6}
        if($first.Design.SlideMaster.Background.Fill.Type -ne $fillType -or $first.CustomLayout.Background.Fill.Type -ne $fillType -or
            $saved.Slides.Item(2).Background.Fill.ForeColor.RGB -ne 0xCEDCF0 -or
            $first.Shapes.Item('评审说明').TextFrame.TextRange.Text -ne '评审内容 · 原有文本' -or
            $first.NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text -ne '保留演讲者备注'){
            throw 'PowerPoint 重开的图片背景、正文或备注不符'
        }
        $maxDelta=0
        $samples=0
        $points=if($Tile){
            foreach($x in 1..23){foreach($y in 14..24){ ,@(($x/25),($y/25)) }}
        }else{,@(0.02,0.02); ,@(0.25,0.71); ,@(0.425,0.30); ,@(0.77,0.61); ,@(0.97,0.92)}
        foreach($i in 1..3){
            $reference=Join-Path $result.work "PowerPoint 图片背景 $i.png"
            $saved.Slides.Item($i).Export($reference,'PNG',1280,$height)
            $actual=[Drawing.Bitmap]::new($result.canvases[$i-1])
            $expected=[Drawing.Bitmap]::new($reference)
            try {
                foreach($point in $points){
                    $x,$y=$point
                    $a=$actual.GetPixel([int]($x*$actual.Width),[int]($y*$actual.Height))
                    $px=[int]($x*$expected.Width)
                    $py=[int]($y*$expected.Height)
                    $b=$expected.GetPixel($px,$py)
                    if($Tile -and @(@(($px-6),$py), @(($px+6),$py), @($px,($py-6)), @($px,($py+6))).Where({$expected.GetPixel($_[0],$_[1]).ToArgb() -ne $b.ToArgb()}).Count){continue}
                    $samples++
                    $delta=[Math]::Max([Math]::Abs($a.R-$b.R),[Math]::Max([Math]::Abs($a.G-$b.G),[Math]::Abs($a.B-$b.B)))
                    $maxDelta=[Math]::Max($maxDelta,$delta)
                    if($delta -gt 3){throw "第 $i 页图片背景 $x,$y 与 PowerPoint 不符：$($a.Name) / $($b.Name)，通道差 $delta"}
                }
            } finally {$actual.Dispose();$expected.Dispose()}
        }
        if($Tile -and $samples -lt 400){throw '图片平铺可比较的内部采样过少'}
        [pscustomobject]@{ Saved=$edited; ChangedParts=$changed; Asset=$asset[0]; Canvas=$result.canvases; MaxColorDelta=$maxDelta; Samples=$samples }|ConvertTo-Json -Compress
        return
    }finally{$saved.Close()}
}
if($Gradient){
    $expected=@($result.layoutPart,$result.masterPart)|Sort-Object
    if($sourceParts.Count -ne $savedParts.Count -or ($changed -join ',') -ne ($expected -join ',')){
        throw "背景编辑修改了无关部件：$changed"
    }
    $saved=$app.Presentations.Open($edited,-1,0,0)
    try {
        $first=$saved.Slides.Item(1)
        $master=$first.Design.SlideMaster.Background.Fill
        $layout=$first.CustomLayout.Background.Fill
        if($master.Type -ne 3 -or $master.GradientStops.Count -ne 2 -or
            $master.GradientStops.Item(1).Color.ObjectThemeColor -ne 5 -or $master.GradientStops.Item(2).Color.RGB -ne 0xE7C7A3 -or
            $layout.Type -ne 3 -or $layout.GradientStops.Count -ne 2 -or
            $layout.GradientStops.Item(1).Color.RGB -ne 0x7F593D -or $layout.GradientStops.Item(2).Color.RGB -ne 0xE4E6F2 -or
            $saved.Slides.Item(2).Background.Fill.ForeColor.RGB -ne 0xCEDCF0 -or
            $first.Shapes.Item('评审说明').TextFrame.TextRange.Text -ne '评审内容 · 原有文本' -or
            $first.NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text -ne '保留演讲者备注'){
            throw 'PowerPoint 重开的渐变色标、主题色、页面背景或内容不符'
        }
        Add-Type -AssemblyName System.Drawing
        $maxDelta=0
        foreach($i in 1..3){
            $reference=Join-Path $result.work "PowerPoint 渐变背景 $i.png"
            $saved.Slides.Item($i).Export($reference,'PNG',1280,$height)
            $actual=[Drawing.Bitmap]::new($result.canvases[$i-1])
            $expected=[Drawing.Bitmap]::new($reference)
            try {
                foreach($point in @(@(0.02,0.02), @(0.25,0.71), @(0.50,0.50), @(0.77,0.61), @(0.97,0.92))){
                    $x,$y=$point
                    $a=$actual.GetPixel([int]($x*$actual.Width),[int]($y*$actual.Height))
                    $b=$expected.GetPixel([int]($x*$expected.Width),[int]($y*$expected.Height))
                    $delta=[Math]::Max([Math]::Abs($a.R-$b.R),[Math]::Max([Math]::Abs($a.G-$b.G),[Math]::Abs($a.B-$b.B)))
                    $maxDelta=[Math]::Max($maxDelta,$delta)
                    if($delta -gt 8){throw "第 $i 页渐变背景 $x,$y 与 PowerPoint 不符：$($a.Name) / $($b.Name)，通道差 $delta"}
                }
            } finally {$actual.Dispose();$expected.Dispose()}
        }
        [pscustomobject]@{ Saved=$edited; ChangedParts=$changed; Canvas=$result.canvases; MaxColorDelta=$maxDelta }|ConvertTo-Json -Compress
        return
    }finally{$saved.Close()}
}
if($Appearance){
    $expected=@($result.layoutPart,$result.masterPart)|Sort-Object
    if($sourceParts.Count -ne $savedParts.Count -or ($changed -join ',') -ne ($expected -join ',')){
        throw "修改了无关部件：$changed"
    }
    $saved=$app.Presentations.Open($edited,-1,0,0)
    try {
        $first=$saved.Slides.Item(1)
        if($first.CustomLayout.Name -ne '交付 & 版式' -or
            $first.Shapes.Item('评审说明').TextFrame.TextRange.Text -ne '评审内容 · 原有文本' -or
            $first.NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text -ne '保留演讲者备注'){
            throw 'PowerPoint 重开后的版式名、正文或备注不符'
        }
        Add-Type -AssemblyName System.Drawing
        $pixels=foreach($index in 1..3){
            $file=Join-Path $result.work "PowerPoint 母版外观 $index.png"
            $saved.Slides.Item($index).Export($file,'PNG',1280,$height)
            $image=[Drawing.Bitmap]::new($file)
            try {$image.GetPixel(10,10).Name.Substring(2).ToUpperInvariant()}
            finally {$image.Dispose()}
        }
        if(($pixels -join ',') -ne 'E0CCA6,F0DCCE,5577AA'){
            throw "PowerPoint 的继承背景不符：$pixels"
        }
        [pscustomobject]@{ Saved=$edited; ChangedParts=$changed; Backgrounds=$pixels }|ConvertTo-Json -Compress
        return
    }finally{$saved.Close()}
}
if($sourceParts.Count -ne $savedParts.Count -or ($changed -join ',') -ne 'ppt/slides/_rels/slide1.xml.rels,ppt/slides/_rels/slide2.xml.rels'){
    throw "保存版式改动了意外的部件：$changed"
}

$saved=$app.Presentations.Open($edited,-1,0,0)
try {
    foreach($page in $saved.Slides){
        if($page.CustomLayout.Name -ne '评审版式'){throw 'PowerPoint 重开未采用目标版式'}
        if($CrossMaster -and $page.Design.SlideMaster.Theme.ThemeColorScheme.Colors(5).RGB -ne 0x337722){throw '切换版式后未绑定目标母版的主题'}
    }
    $first=$saved.Slides.Item(1)
    if($first.Shapes.Item('评审说明').TextFrame.TextRange.Text -ne '评审内容 · 原有文本'){throw '原有正文未保留'}
    if($first.NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text -ne '保留演讲者备注'){throw '演讲者备注未保留'}
    $first.Export((Join-Path $result.work 'PowerPoint 新版式.png'),'PNG',1280,$height)
    $saved.Slides.Item(2).Export((Join-Path $result.work 'PowerPoint 保留自定义背景.png'),'PNG',1280,$height)
    Add-Type -AssemblyName System.Drawing
    $pixels=foreach($file in @('PowerPoint 新版式.png','PowerPoint 保留自定义背景.png')){
        $image=[Drawing.Bitmap]::new((Join-Path $result.work $file))
        try {$image.GetPixel(10,10).Name.Substring(2).ToUpperInvariant()}
        finally {$image.Dispose()}
    }
    if(($pixels -join ',') -ne 'FCE8DD,F0DCCE'){throw "PowerPoint 的背景颜色不匹配：$pixels"}
    [pscustomobject]@{work=$result.work; Layout='评审版式'; ChangedParts=$changed; Backgrounds=$pixels}|ConvertTo-Json -Depth 5 -Compress
} finally {$saved.Close()}
