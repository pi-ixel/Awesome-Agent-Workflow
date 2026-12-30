param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$Empty)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$file=Join-Path $dir '备注与讲义.pptx'
$app=New-Object -ComObject PowerPoint.Application
$source=$app.Presentations.Add(0)
try {
    foreach($index in 1..2){
        $slide=$source.Slides.Add($index,2)
        $slide.Shapes.Title.TextFrame.TextRange.Text="Slide $index"
    }
    if(!$Empty){
        $source.Slides.Item(1).NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text='Speaker note one'
        $source.Slides.Item(2).NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text='Speaker note two'
        foreach($target in @('Notes','Handout')){
            $part="${target}Master"
            $settings=$source.$part.HeadersFooters
            $settings.Header.Text="$target header"
            $settings.Header.Visible=-1
            $settings.Footer.Text="$target footer"
            $settings.Footer.Visible=-1
            $settings.DateAndTime.UseFormat=0
            $settings.DateAndTime.Text="$target date"
            $settings.DateAndTime.Visible=-1
            $settings.SlideNumber.Visible=-1
        }
    }
    $source.SaveAs($file,24)
} finally {$source.Close()}

if($Empty){
    $zip=[IO.Compression.ZipFile]::OpenRead($file)
    try {
        if($zip.Entries.FullName -match '^ppt/(notesMasters|handoutMasters)/'){
            throw '新建母版样本应从无打印母版开始'
        }
    }finally{$zip.Dispose()}
}

$hash=(Get-FileHash -LiteralPath $file).Hash
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$mode=if($Empty){'print-fields-empty'}else{'print-fields'}
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dir $edge $mode
if($LASTEXITCODE){throw '备注页与讲义交互验收失败'}
if((Get-FileHash -LiteralPath $file).Hash -ne $hash){throw '原件发生了变化'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $file)
$notesOutput=Join-Path $result.work 'Notes.xps'
$handoutOutput=Join-Path $result.work 'Handout.xps'
$native=$app.Presentations.Open($edited,-1,0,0)
try {
    $notes=$native.NotesMaster.HeadersFooters
    $handout=$native.HandoutMaster.HeadersFooters
    if($notes.Header.Visible -ne -1 -or $notes.Header.Text -ne 'Updated notes header' -or
       $notes.Footer.Visible -ne 0 -or $notes.DateAndTime.Text -ne '2027-01-02' -or
       $notes.DateAndTime.UseFormat -ne 0 -or $notes.SlideNumber.Visible -ne -1 -or
       $handout.Header.Visible -ne 0 -or $handout.Footer.Visible -ne -1 -or
       $handout.Footer.Text -ne 'Handout review' -or $handout.DateAndTime.UseFormat -ne -1 -or
       $handout.DateAndTime.Format -ne 2){
        throw 'PowerPoint 重开后的打印母版字段不匹配'
    }
    if(!$Empty){
        if($notes.Footer.Text -ne 'Notes footer' -or
           $native.Slides.Item(1).NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text -ne 'Speaker note one' -or
           $native.Slides.Item(2).NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text -ne 'Edited note two'){
            throw '原有母版文字或演讲者备注发生非预期变化'
        }
    }
    $range=$native.PrintOptions.Ranges.Add(1,$native.Slides.Count)
    $native.ExportAsFixedFormat($notesOutput,1,2,0,2,5,0,$range,1)
    $native.ExportAsFixedFormat($handoutOutput,1,2,0,2,2,0,$range,1)
}finally{$native.Close()}

function Read-PrintedPages([string]$path){
    $archive=[IO.Compression.ZipFile]::OpenRead($path)
    try{
        foreach($entry in $archive.Entries|Where-Object FullName -like '*.fpage'){
            $reader=[IO.StreamReader]::new($entry.Open())
            try{[xml]$page=$reader.ReadToEnd()}finally{$reader.Dispose()}
            $glyphs=@($page.SelectNodes('//*[local-name()="Glyphs"]')|ForEach-Object {$_.GetAttribute('UnicodeString')})
            [pscustomobject]@{page=$entry.Name; glyphs=$glyphs}
        }
    }finally{$archive.Dispose()}
}
$printedNotes=@(Read-PrintedPages $notesOutput)
$printedHandout=@(Read-PrintedPages $handoutOutput)
if($printedNotes.Count -ne 2 -or $printedHandout.Count -ne 1){
    throw 'PowerPoint 打印页数不匹配'
}
foreach($index in 0..1){
    $glyphs=$printedNotes[$index].glyphs
    if($glyphs -notcontains 'Updated notes header' -or $glyphs -contains 'Notes footer' -or
       $glyphs -notcontains [string]($index+1) -or ($glyphs -join '') -notmatch '2027-01-02' -or
       $glyphs -notcontains "Slide $($index+1)"){
        throw "实际备注页上显示的页眉、页脚、日期或页码不匹配：$($glyphs -join '|')"
    }
}
$glyphs=$printedHandout[0].glyphs
if($glyphs -contains 'Handout header' -or $glyphs -notcontains 'Handout review' -or
   (!$Empty -and $glyphs -notcontains '1')){
    throw "实际讲义上显示的页眉或页脚不匹配：$($glyphs -join '|')"
}
@{work=$result.work;notes=$notesOutput;handout=$handoutOutput}|ConvertTo-Json -Compress
