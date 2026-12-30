param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$Frame,[switch]$TemplateFrame,[switch]$Anchor)
$ErrorActionPreference='Stop'
if($Frame -and $TemplateFrame){throw '请单独运行母版占位符用例'}
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$file=Join-Path $dir '占位符继承.pptx'
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    if($TemplateFrame){
        $masterTitle=$deck.SlideMaster.Shapes.Title
        $masterTitle.Left=70
        $masterTitle.Top=80
        $masterTitle.Width=470
        $masterTitle.Height=62
    }
    $base=$deck.SlideMaster.CustomLayouts.Item(2)
    $initial=$base.Duplicate()
    $initial.Name='初稿版式'
    $initial.Shapes.Title.Left=88
    $title=$initial.Shapes.Title.TextFrame.TextRange.Font
    $title.NameAscii='Arial'
    $title.Size=36
    $title.Color.RGB=0xA03514
    $review=$base.Duplicate()
    $review.Name='评审标题版式'
    if(-not $TemplateFrame){
        $review.Shapes.Title.Left=144
        $review.Shapes.Title.Top=120
    }
    $title=$review.Shapes.Title.TextFrame.TextRange.Font
    $title.NameAscii='Calibri'
    $title.Size=42
    $title.Color.RGB=0x875527
    if($Anchor){
        $initial.Shapes.Title.Height=100
        $review.Shapes.Title.Height=100
        $initial.Shapes.Title.TextFrame.VerticalAnchor=1
        $review.Shapes.Title.TextFrame.VerticalAnchor=4
    }
    $page=$deck.Slides.AddSlide(1,$initial)
    $page.Shapes.Title.TextFrame.TextRange.Text='Inherited title'
    if($Anchor){
        $rect=$page.Shapes.AddShape(1,480,290,300,130)
        $rect.Name='Aligned Drawing'
        $rect.TextFrame.TextRange.Text='Drawing text'
        $rect.TextFrame.TextRange.Font.Size=24
        $rect.TextFrame.VerticalAnchor=1
    }
    $second=$deck.Slides.AddSlide(2,$review)
    if($TemplateFrame){
        $second.Shapes.Title.TextFrame.TextRange.Text='Master title'
        $third=$deck.Slides.AddSlide(3,$initial)
        $third.Shapes.Title.TextFrame.TextRange.Text='Slide override'
        $third.Shapes.Title.Left=300
    }
    $deck.SaveAs($file,24)
    $height=[int][Math]::Round(1280*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
    $page.Export((Join-Path $dir 'reference-1.png'),'PNG',1280,$height)
} finally {$deck.Close()}

$hash=(Get-FileHash -LiteralPath $file).Hash
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$mode=if($Anchor){'placeholder-anchor'}elseif($TemplateFrame){'template-placeholder-frame'}elseif($Frame){'placeholder-frame'}else{'placeholders'}
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dir $edge $mode
if($LASTEXITCODE){throw '占位符交互验收失败'}
if((Get-FileHash -LiteralPath $file).Hash -ne $hash){throw '原件发生了变化'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $file)

if($Anchor){
    $archive=[IO.Compression.ZipFile]::OpenRead($edited)
    try{
        $entry=$archive.GetEntry('ppt/slides/slide1.xml')
        $reader=[IO.StreamReader]::new($entry.Open())
        try{[xml]$xml=$reader.ReadToEnd()}finally{$reader.Dispose()}
        $ns=[Xml.XmlNamespaceManager]::new($xml.NameTable)
        $ns.AddNamespace('p','http://schemas.openxmlformats.org/presentationml/2006/main')
        $ns.AddNamespace('a','http://schemas.openxmlformats.org/drawingml/2006/main')
        $titleProperties=$xml.SelectSingleNode('//p:sp[p:nvSpPr/p:nvPr/p:ph[@type="title"]]/p:txBody/a:bodyPr',$ns)
        if ($null -eq $titleProperties -or $titleProperties.HasAttribute('anchor')){
            throw '跟随版式应清除占位符本地对齐属性'
        }
    }finally{$archive.Dispose()}
    $saved=$app.Presentations.Open($edited,-1,0,0)
    try{
        $slide=$saved.Slides.Item(1)
        $title=$slide.Shapes.Title
        $rect=$slide.Shapes.Item('Aligned Drawing')
        if($slide.CustomLayout.Name -ne '评审标题版式' -or $title.TextFrame.VerticalAnchor -ne 4 -or
            $rect.TextFrame.VerticalAnchor -ne 3 -or $rect.TextFrame.TextRange.Text -ne 'Drawing text'){
            throw 'PowerPoint 重开后的继承或绘图形状纵向对齐不符'
        }
        $slide.Export((Join-Path $dir 'PowerPoint 版式纵向对齐.png'),'PNG',1280,$height)
    }finally{$saved.Close()}
    "占位符继承、版式切换、绘图形状与 PowerPoint 重开通过。截图 $($result.screenshot)"
    return
}

if($TemplateFrame){
    function Read-PartHashes([string]$Path){
        $archive=[IO.Compression.ZipFile]::OpenRead($Path)
        try{
            $hashes=@{}
            foreach($entry in $archive.Entries){
                $stream=$entry.Open()
                try{$hashes[$entry.FullName]=(Get-FileHash -InputStream $stream).Hash}
                finally{$stream.Dispose()}
            }
            $hashes
        }finally{$archive.Dispose()}
    }
    $before=Read-PartHashes $file
    $after=Read-PartHashes $edited
    $changed=@($before.Keys|Where-Object {$before[$_] -ne $after[$_]}|Sort-Object)
    if($before.Count -ne $after.Count -or ($changed -join ',') -ne (($result.parts|Sort-Object) -join ',')){
        throw "保存占位符位置改动了其他部件：$changed"
    }
    $saved=$app.Presentations.Open($edited,-1,0,0)
    try{
        $checks=@(
            @{Text='Inherited title'; X=190; Width=420},
            @{Text='Master title'; X=64; Top=114; Width=470; Rotation=12},
            @{Text='Slide override'; X=300}
        )
        for($i=0;$i -lt $checks.Count;$i++){
            $page=$saved.Slides.Item($i+1)
            $title=$page.Shapes.Title
            $expected=$checks[$i]
            if($title.TextFrame.TextRange.Text -ne $expected.Text -or
                [Math]::Abs($title.Left-$expected.X) -gt 0.05 -or
                ($expected.ContainsKey('Top') -and [Math]::Abs($title.Top-$expected.Top) -gt 0.05) -or
                ($expected.ContainsKey('Width') -and [Math]::Abs($title.Width-$expected.Width) -gt 0.05) -or
                ($expected.ContainsKey('Rotation') -and [Math]::Abs($title.Rotation-$expected.Rotation) -gt 0.05)){
                throw "PowerPoint 第 $($i+1) 页的标题位置或正文不符，X=$($title.Left) Y=$($title.Top) Width=$($title.Width)"
            }
        }
        $image=Join-Path $result.work 'PowerPoint 母版占位符重开.png'
        $saved.Slides.Item(2).Export($image,'PNG',1280,$height)
        [pscustomobject]@{Saved=$edited; PowerPoint=$image; ChangedParts=$changed}|ConvertTo-Json -Compress
        return
    }finally{$saved.Close()}
}

if($Frame){
    $direct=$app.Presentations.Open($result.directFile,-1,0,0)
    try{
        $slide=$direct.Slides.Item(1)
        $title=$slide.Shapes.Title
        if($slide.CustomLayout.Name -ne '评审标题版式' -or
           [Math]::Abs($title.Left-180) -gt 0.05 -or [Math]::Abs($title.Top-96) -gt 0.05 -or
           [Math]::Abs($title.Width-420) -gt 0.05 -or [Math]::Abs($title.Height-60) -gt 0.05 -or
           [Math]::Abs($title.Rotation-15) -gt 0.05 -or $title.TextFrame.TextRange.Text -ne 'Inherited title'){
            throw 'PowerPoint 重开后的本页位置覆盖不匹配'
        }
    }finally{$direct.Close()}
}

$archive=[IO.Compression.ZipFile]::OpenRead($edited)
try {
    $reader=[IO.StreamReader]::new($archive.GetEntry('ppt/slides/slide1.xml').Open())
    try {[xml]$slide=$reader.ReadToEnd()} finally {$reader.Dispose()}
    $ns=[Xml.XmlNamespaceManager]::new($slide.NameTable)
    $ns.AddNamespace('p','http://schemas.openxmlformats.org/presentationml/2006/main')
    $ns.AddNamespace('a','http://schemas.openxmlformats.org/drawingml/2006/main')
    $sources=$slide.SelectNodes('//p:sp[p:nvSpPr/p:nvPr/p:ph]',$ns)
    if($sources.Count -ne 2){throw '占位符未以原生对象保存'}
    foreach($source in $sources){
        if($source.SelectSingleNode('./p:spPr/a:xfrm|.//a:rPr[@sz]|.//a:rPr/a:latin|.//a:rPr/a:solidFill',$ns)){
            throw '保存文字时把继承的位置或样式固化到幻灯片'
        }
    }
} finally {$archive.Dispose()}

$saved=$app.Presentations.Open($edited,-1,0,0)
try {
    $page=$saved.Slides.Item(1)
    $title=$page.Shapes.Title
    $titleText=$title.TextFrame.TextRange
    $expectedTitle=if($Frame){'Inherited title'}else{'Updated title'}
    $expectedBody=if($Frame){''}else{'New body'}
    if($page.CustomLayout.Name -ne '评审标题版式' -or $titleText.Text -ne $expectedTitle -or $page.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text -ne $expectedBody){
        throw 'PowerPoint 重开后占位符正文或版式不匹配'
    }
    if([Math]::Abs($title.Left-144) -gt 0.05 -or [Math]::Abs($title.Top-120) -gt 0.05 -or $titleText.Font.Size -ne 42 -or $titleText.Font.NameAscii -ne 'Calibri' -or $titleText.Font.Color.RGB -ne 0x875527){
        throw 'PowerPoint 重开后的占位符继承样式不匹配'
    }
    $image=Join-Path $result.work 'PowerPoint 占位符重开.png'
    $page.Export($image,'PNG',1280,$height)
    [pscustomobject]@{work=$result.work; powerPoint=$image; titleLeft=$title.Left; titleFont=$titleText.Font.NameAscii; titleSize=$titleText.Font.Size}|ConvertTo-Json -Depth 5 -Compress
} finally {$saved.Close()}
