param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample=Join-Path $dir '查找替换.pptx'
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app=New-Object -ComObject PowerPoint.Application

function Get-NotesTextRange($slide) {
    $placeholders=$slide.NotesPage.Shapes.Placeholders
    for ($i=1; $i -le $placeholders.Count; $i++) {
        $holder=$placeholders.Item($i)
        if ($holder.PlaceholderFormat.Type -eq 2) { return $holder.TextFrame.TextRange }
    }
    throw '缺少讲者备注占位符'
}

$deck=$app.Presentations.Add(0)
try {
    foreach($page in 1..2) {
        $slide=$deck.Slides.Add($page,12)
        $title=$slide.Shapes.AddTextbox(1,48,70,500,60).TextFrame.TextRange
        $title.Text=@('Item 12','Item 34')[$page-1]
        $title.Font.Size=28
        $note=Get-NotesTextRange $slide
        $note.Text=@('Item 90','Item 91')[$page-1]
    }
    $table=$deck.Slides.Item(1).Shapes.AddTable(1,2,48,150,600,95).Table
    $range=$table.Cell(1,1).Shape.TextFrame.TextRange
    $range.Text='Item 56 & Item 78'
    $range.Characters(1,4).Font.Bold=-1
    $table.Cell(1,2).Shape.TextFrame.TextRange.Text='原样保留'
    $deck.SaveAs($sample,24)
}finally{$deck.Close()}
$hash=(Get-FileHash -LiteralPath $sample).Hash
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'find-edit'
if ($LASTEXITCODE) { throw '查找、替换和格式化浏览器验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '样本原件被修改' }
$run=$result | ConvertFrom-Json
$saved=Join-Path $run.work (Split-Path $sample -Leaf)
$deck=$app.Presentations.Open($saved,-1,0,0)
try {
    $first=$deck.Slides.Item(1)
    $second=$deck.Slides.Item(2)
    $title=$first.Shapes.Item(1).TextFrame.TextRange
    $table=$first.Shapes.Item(2).Table
    $body=$table.Cell(1,1).Shape.TextFrame.TextRange
    if ($title.Text -cne 'Ready 12' -or $title.Characters(1,5).Font.Color.RGB -ne 0x0000FF -or
        $title.Characters(1,5).Font.Bold -ne -1 -or
        $second.Shapes.Item(1).TextFrame.TextRange.Text -cne 'Ready 34' -or
        $body.Text -cne 'Milestone 56 & Milestone 78' -or
        $body.Characters(1,12).Font.Italic -ne -1 -or
        $body.Characters(14,1).Font.Italic -ne 0 -or
        $body.Characters(16,12).Font.Italic -ne -1 -or
        $table.Cell(1,2).Shape.TextFrame.TextRange.Text -cne '原样保留' -or
        (Get-NotesTextRange $first).Text -cne 'Ready 90' -or
        (Get-NotesTextRange $second).Text -cne 'Ready 99') {
        throw 'PowerPoint 重开的匹配文本、区间格式、相邻单元格或备注不符'
    }
    [pscustomobject]@{Saved=$saved;Canvas=$run.screenshot} | ConvertTo-Json -Compress
}finally{$deck.Close()}
