param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample=Join-Path $dir '段落默认样式.pptx'
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth=960
    $deck.PageSetup.SlideHeight=540
    $page=$deck.Slides.Add(1,12)
    $shape=$page.Shapes.AddTextbox(1,80,130,680,200)
    $shape.TextFrame.TextRange.Text="HeadAlpha`rTailOmega"
    $deck.SaveAs($sample,24)
} finally { $deck.Close() }

$drawing='http://schemas.openxmlformats.org/drawingml/2006/main'
$presentation='http://schemas.openxmlformats.org/presentationml/2006/main'
function Edit-Part($package,[string]$part,[scriptblock]$edit) {
    $entry=$package.GetEntry($part)
    $reader=[IO.StreamReader]::new($entry.Open())
    try { [xml]$doc=$reader.ReadToEnd() } finally { $reader.Dispose() }
    $ns=[Xml.XmlNamespaceManager]::new($doc.NameTable)
    $ns.AddNamespace('a',$drawing)
    $ns.AddNamespace('p',$presentation)
    & $edit $doc $ns
    $entry.Delete()
    $stream=$package.CreateEntry($part).Open()
    try { $doc.Save($stream) } finally { $stream.Dispose() }
}
$zip=[IO.Compression.ZipFile]::Open($sample,'Update')
try {
    Edit-Part $zip 'ppt/slides/slide1.xml' {
        param($doc,$ns)
        $body=$doc.SelectSingleNode('//p:txBody',$ns)
        $body.InnerXml=@'
<a:bodyPr/><a:lstStyle><a:lvl1pPr><a:defRPr sz="2000" b="1"><a:solidFill><a:srgbClr val="244C85"/></a:solidFill><a:latin typeface="Arial"/></a:defRPr></a:lvl1pPr></a:lstStyle>
<a:p><a:pPr><a:defRPr sz="2800" b="1"/></a:pPr><a:r><a:t>HeadAlpha</a:t></a:r></a:p>
<a:p><a:pPr lvl="1"/><a:r><a:rPr u="sng"/><a:t>TailOmega</a:t></a:r></a:p>
'@
    }
    Edit-Part $zip 'ppt/presentation.xml' {
        param($doc,$ns)
        $level=$doc.SelectSingleNode('//p:defaultTextStyle/a:lvl2pPr',$ns)
        $level.InnerXml='<a:defRPr sz="1600" i="1"><a:solidFill><a:srgbClr val="9F2E22"/></a:solidFill><a:latin typeface="Courier New"/></a:defRPr>'
    }
} finally { $zip.Dispose() }
function Test-Fonts($head,$tail) {
    if($head.Name -ne 'Arial' -or $head.Size -ne 28 -or $head.Bold -ne -1 -or $head.Color.RGB -ne 0x854C24 -or
       $tail.Name -ne 'Courier New' -or $tail.Size -ne 16 -or $tail.Bold -ne 0 -or
       $tail.Italic -ne -1 -or $tail.Underline -ne -1 -or $tail.Color.RGB -ne 0x222E9F) {
        throw "PowerPoint 字体样式不一致。首段 $($head.Name), $($head.Size), $($head.Bold), $($head.Color.RGB)。尾段 $($tail.Name), $($tail.Size), $($tail.Bold), $($tail.Italic), $($tail.Underline), $($tail.Color.RGB)"
    }
}
$deck=$app.Presentations.Open($sample,-1,0,0)
try {
    $text=$deck.Slides.Item(1).Shapes.Item(1).TextFrame.TextRange
    Test-Fonts $text.Characters(1,4).Font $text.Characters(15,5).Font
} finally { $deck.Close() }
$hash=(Get-FileHash -LiteralPath $sample).Hash
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$report=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'rich-inherited-flow'
if($LASTEXITCODE){throw 'PPTX 跨段落默认样式验收失败'}
$report=$report|ConvertFrom-Json
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '测试样本原件发生变化'}
$saved=Join-Path $report.work (Split-Path -Leaf $sample)
$deck=$app.Presentations.Open($saved,-1,0,0)
try {
    $page=$deck.Slides.Item(1)
    $text=$page.Shapes.Item(1).TextFrame.TextRange
    if($text.Text -ne $report.expected -or $text.Paragraphs().Count -ne 1){throw '保存后没有合并为一个段落'}
    Test-Fonts $text.Characters(1,11).Font $text.Characters(12,5).Font
    $page.Export((Join-Path $dir 'reference-1.png'),'PNG',1280,720)
} finally { $deck.Close() }
node (Join-Path $PSScriptRoot 'verify-ui.cjs') $saved $dir $edge 'rich-inherited-preview'
if($LASTEXITCODE){throw 'PowerPoint 与 AAW 字体并排对照失败'}
