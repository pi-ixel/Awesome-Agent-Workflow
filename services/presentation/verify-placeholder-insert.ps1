param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$file=Join-Path $dir '新建占位符.pptx'
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    $layouts=$deck.SlideMaster.CustomLayouts
    $editedLayout=$layouts.Item(2).Duplicate()
    $editedLayout.Name='可用标题与正文'
    $editedLayout.Shapes.Title.Left=144
    $font=$editedLayout.Shapes.Title.TextFrame.TextRange.Font
    $font.NameAscii='Calibri'
    $font.Size=42
    $font.Color.RGB=0x875527
    $blank=$layouts.Add($layouts.Count+1)
    $blank.Name='无占位符'
    $blank.Shapes.Title.Delete()
    $page=$deck.Slides.AddSlide(1,$blank)
    $deck.Slides.AddSlide(2,$editedLayout)|Out-Null
    $deck.SaveAs($file,24)
    $height=[int][Math]::Round(1280*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
    $page.Export((Join-Path $dir 'reference-1.png'),'PNG',1280,$height)
} finally {$deck.Close()}

$hash=(Get-FileHash -LiteralPath $file).Hash
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dir $edge placeholder-insert
if($LASTEXITCODE){throw '新建占位符验收失败'}
if((Get-FileHash -LiteralPath $file).Hash -ne $hash){throw '原件发生了变化'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $file)

$archive=[IO.Compression.ZipFile]::OpenRead($edited)
try {
    foreach($entry in $archive.Entries|Where-Object {$_.FullName -match '^ppt/slides/[^/]+\.xml$'}){
        $reader=[IO.StreamReader]::new($entry.Open())
        try {$xml=$reader.ReadToEnd()} finally {$reader.Dispose()}
        if($xml -notmatch 'Created title'){continue}
        [xml]$slide=$xml
        $ns=[Xml.XmlNamespaceManager]::new($slide.NameTable)
        $ns.AddNamespace('p','http://schemas.openxmlformats.org/presentationml/2006/main')
        $ns.AddNamespace('a','http://schemas.openxmlformats.org/drawingml/2006/main')
        $slots=$slide.SelectNodes('//p:sp[p:nvSpPr/p:nvPr/p:ph]',$ns)
        if($slots.Count -ne 2){throw '未保留两个原生占位符'}
        foreach($slot in $slots){
            if($slot.SelectSingleNode('./p:spPr/a:xfrm|.//a:rPr[@sz]|.//a:rPr/a:latin|.//a:rPr/a:solidFill',$ns)){
                throw '保存时把继承样式固化为直接格式'
            }
        }
    }
} finally {$archive.Dispose()}

$saved=$app.Presentations.Open($edited,-1,0,0)
try {
    if($saved.Slides.Count -ne 3){throw '复制页未保存'}
    foreach($index in 1..2){
        $page=$saved.Slides.Item($index)
        $title=$page.Shapes.Title
        $titleText=$title.TextFrame.TextRange
        $body=$page.Shapes.Item('评审条目').TextFrame.TextRange.Text
        if($page.CustomLayout.Name -ne '可用标题与正文' -or $titleText.Text -ne 'Created title' -or $body -ne "First line`rSecond line"){
            throw 'PowerPoint 重开后占位符的文字或版式不匹配'
        }
        if([Math]::Abs($title.Left-144) -gt 0.05 -or $titleText.Font.Size -ne 42 -or $titleText.Font.NameAscii -ne 'Calibri' -or $titleText.Font.Color.RGB -ne 0x875527){
            throw 'PowerPoint 重开后未继承标题样式'
        }
    }
    $image=Join-Path $result.work 'PowerPoint 新建占位符重开.png'
    $saved.Slides.Item(1).Export($image,'PNG',1280,$height)
    [pscustomobject]@{work=$result.work;powerPoint=$image;copyCount=2}|ConvertTo-Json -Compress
} finally {$saved.Close()}
