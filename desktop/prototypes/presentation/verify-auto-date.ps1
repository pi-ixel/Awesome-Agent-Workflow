param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [ValidateSet('ja-JP','ko-KR','zh-TW','th-TH','ar-SA','ar-EG','he-IL',
        'it-IT','nl-NL','ru-RU','pl-PL','uk-UA','tr-TR','sv-SE','pt-PT',
        'fr-CA','es-MX','en-AU','en-CA','de-CH','fr-CH','cs-CZ','da-DK','nb-NO',
        'fi-FI','el-GR','id-ID','hi-IN','ro-RO','hu-HU','sk-SK','sl-SI','hr-HR','bg-BG',
        'sr-Latn-RS','vi-VN','et-EE','lv-LV','lt-LT','fa-IR')][string]$Language,
    [switch]$ReferenceOnly
)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$file=Join-Path $dir '自动日期.pptx'
$rtl=$Language -in @('ar-SA','ar-EG','he-IL','fa-IR')
$lastSlide=if($rtl){24}else{17}
$fieldSlides=if($rtl){@(1..14)+@(18..24)}else{@(1..14)}
$app=New-Object -ComObject PowerPoint.Application
$source=$app.Presentations.Add(0)
try {
    $samples=@(foreach($index in 1..$lastSlide){
        $slide=$source.Slides.Add($index,2)
        $slide.Shapes.Title.TextFrame.TextRange.Text="Format $index"
        if($index -eq 17){
            $date=$slide.HeadersFooters.DateAndTime
            $date.Visible=-1
            $date.UseFormat=0
            $date.Text='原有固定日期'
        }
        if($index -notin $fieldSlides){continue}
        $date=$slide.HeadersFooters.DateAndTime
        $date.Visible=-1
        $date.UseFormat=-1
        $date.Format=if($index -gt 17){$index-3}else{$index}
        if($index -le 7){
            $shape=$slide.Shapes|Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 16}
            $shape.TextFrame.TextRange.Text
        }
    })
    $source.SaveAs($file,24)
    ConvertTo-Json -InputObject $samples -Compress | Set-Content (Join-Path $dir 'native-dates.json') -Encoding utf8NoBOM
} finally {$source.Close()}

$zip=[IO.Compression.ZipFile]::Open($file,'Update')
try {
    foreach($index in $(if($Language){$fieldSlides}else{2})){
        $part="ppt/slides/slide$index.xml"
        $entry=$zip.GetEntry($part)
        $reader=[IO.StreamReader]::new($entry.Open())
        try {$markup=$reader.ReadToEnd()} finally {$reader.Dispose()}
        $entry.Delete()
        if($Language){
            $markup=[regex]::Replace($markup,'<a:fld\b.*?</a:fld>',{
                param($field)
                $localized=[regex]::Replace($field.Value,'(<a:rPr\b[^>]*\blang=")[^"]+',
                    ('${1}'+$Language))
                [regex]::Replace($localized,'(<a:t>).*?(</a:t>)','$1EXPIRED DATE$2')
            })
        }else{
            $markup=[regex]::Replace($markup,'(<a:fld\b[^>]*\btype="datetime2"[^>]*>.*?<a:t>).*?(</a:t>)','$1EXPIRED DATE$2')
        }
        if(!$markup.Contains('EXPIRED DATE')){throw "第 $index 页 PowerPoint 样本没有日期字段"}
        $writer=[IO.StreamWriter]::new($zip.CreateEntry($part).Open())
        try {$writer.Write($markup)} finally {$writer.Dispose()}
    }
} finally {$zip.Dispose()}

if($Language){
    $original=$app.Presentations.Open($file,-1,0,0)
    try {
        $nativeSamples=@(foreach($index in $fieldSlides){
            $shape=$original.Slides.Item($index).Shapes|Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 16}
            $shape.TextFrame.TextRange.Text
        })
    } finally {$original.Close()}
    @{language=$Language; native=$nativeSamples}|ConvertTo-Json -Compress|Set-Content (Join-Path $dir 'regional-dates.json') -Encoding utf8NoBOM
}
if($ReferenceOnly){return}
$hash=(Get-FileHash -LiteralPath $file).Hash
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$mode=if($Language){'auto-date-regional'}else{'auto-date'}
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dir $edge $mode
if($LASTEXITCODE){throw '自动日期交互验收失败'}
if((Get-FileHash -LiteralPath $file).Hash -ne $hash){throw '修改了原始样本'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $file)
$savedParts=[IO.Compression.ZipFile]::OpenRead($edited)
try {
    foreach ($index in $(if($Language){15,16}else{15,16,17})) {
        $reader=[IO.StreamReader]::new($savedParts.GetEntry("ppt/slides/slide$index.xml").Open())
        try {[xml]$slidePart=$reader.ReadToEnd()} finally {$reader.Dispose()}
        $ns=[Xml.XmlNamespaceManager]::new($slidePart.NameTable)
        $ns.AddNamespace('a','http://schemas.openxmlformats.org/drawingml/2006/main')
        $field=$slidePart.SelectSingleNode('//a:fld[starts-with(@type,"datetime") or starts-with(@type,"uaqdatetime")]', $ns)
        if ($null -eq $field -or $field.GetAttribute('id') -cnotmatch '^\{[0-9A-F]{8}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{12}\}$') {
            throw "第 $index 页自动日期字段的 GUID 不符合 DrawingML XML Schema"
        }
    }
} finally {$savedParts.Dispose()}
$native=$app.Presentations.Open($edited,-1,0,0)
try {
    if($Language){
        $lcid=[Globalization.CultureInfo]::GetCultureInfo($Language).LCID
        foreach($index in @(15,16)){
            $slide=$native.Slides.Item($index)
            $date=$slide.HeadersFooters.DateAndTime
            $shape=$slide.Shapes|Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 16}
            $expected=if($index -eq 15){$result.format}else{$result.cliFormat}
            if($date.Visible -ne -1 -or $date.UseFormat -ne -1 -or $date.Format -ne $expected -or
               $shape.TextFrame.TextRange.LanguageID -ne $lcid -or
               $shape.TextFrame.TextRange.Text -ne $nativeSamples[$expected - 1]){
                throw "PowerPoint 重开未读回 $Language 第 $index 页的原生日期"
            }
        }
        @{work=$result.work;language=$Language;formats=$nativeSamples.Count;PowerPointReopened=$true}|ConvertTo-Json -Compress
        return
    }
    $fixed=$native.Slides.Item(2).HeadersFooters.DateAndTime
    if($fixed.UseFormat -ne 0 -or $fixed.Text -ne '2027-01-02 固定日期'){
        throw 'PowerPoint 未读取到由自动日期改成的固定文字'
    }
    foreach($expected in @(@{slide=3;format=4},@{slide=15;format=2},@{slide=16;format=3},@{slide=17;format=2})){
        $slide=$native.Slides.Item($expected.slide)
        $date=$slide.HeadersFooters.DateAndTime
        $shape=$slide.Shapes|Where-Object {$_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 16}
        if($date.Visible -ne -1 -or $date.UseFormat -ne -1 -or $date.Format -ne $expected.format){
            throw "第 $($expected.slide) 页的日期字段未按自动日期保存"
        }
        if($expected.slide -in @(15,17) -and $shape.TextFrame.TextRange.Text -ne $result.english){
            throw "PowerPoint 展示的英文日期与预览不一致"
        }
    }
    $height=[int][Math]::Round(1280*$native.PageSetup.SlideHeight/$native.PageSetup.SlideWidth)
    $powerPoint=Join-Path $result.work 'PowerPoint 重开自动日期.png'
    $native.Slides.Item(15).Export($powerPoint,'PNG',1280,$height)
} finally {$native.Close()}
@{work=$result.work;powerPoint=$powerPoint}|ConvertTo-Json -Compress
