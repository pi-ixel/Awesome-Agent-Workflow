param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$Style,[switch]$EmptyStyle,[switch]$SelectionStyle,[switch]$CrossParagraph)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample=Join-Path $dir '表格富文本.pptx'
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth=960
    $deck.PageSetup.SlideHeight=540
    $page=$deck.Slides.Add(1,12)
    $table=$page.Shapes.AddTable(2,2,120,90,600,260).Table
    foreach($r in 1..2) {
        foreach($c in 1..2) {
            $table.Cell($r,$c).Shape.Fill.ForeColor.RGB=0xFFFFFF
        }
    }
    $frame=$table.Cell(1,1).Shape.TextFrame
    $frame.MarginLeft=12
    $frame.MarginRight=12
    $frame.MarginTop=8
    $text=$frame.TextRange
    $text.Text="ALPHA Beta`rGAMMA"
    $text.Font.Name='Arial'
    $text.Font.Size=18
    $text.Characters(1,5).Font.Size=24
    $text.Characters(1,5).Font.Bold=-1
    $text.Characters(1,5).Font.Color.RGB=0x0000D0
    $text.Characters(7,4).Font.Size=14
    $text.Characters(7,4).Font.Italic=-1
    $text.Characters(7,4).Font.Color.RGB=0xC06010
    $last=$text.Paragraphs(2,1)
    $last.ParagraphFormat.Alignment=3
    $last.Font.Underline=-1
    $last.Font.Color.RGB=0x207000
    $last.ParagraphFormat.LineRuleBefore=0
    $last.ParagraphFormat.SpaceBefore=10
    $plain=$table.Cell(1,2).Shape.TextFrame.TextRange
    $plain.Text='Keep'
    $plain.Font.Color.RGB=0
    if ($Style) {
        $table.Cell(2,1).Merge($table.Cell(2,2))
        $table.Cell(2,1).Shape.TextFrame.TextRange.Text='Merged'
    }
    $deck.SaveAs($sample,24)
} finally { $deck.Close() }

$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$file=$sample
$referenceDir=Split-Path $file
$digest=(Get-FileHash -LiteralPath $file).Hash
$deck=$app.Presentations.Open($file,-1,0,0)
try { $deck.Slides.Item(1).Export((Join-Path $referenceDir 'reference-1.png'),'PNG',1920,1080) } finally { $deck.Close() }
$mode=if ($CrossParagraph) { 'table-cross-paragraph' } elseif ($SelectionStyle) { 'table-selection-style' } elseif ($EmptyStyle) { 'table-empty-style' } elseif ($Style) { 'table-run-style' } else { 'table-text' }
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $referenceDir $edge $mode
if ($LASTEXITCODE) { throw "表格文字样式对照失败 $file" }
if ((Get-FileHash -LiteralPath $file).Hash -ne $digest) { throw '表格样本原件发生变化' }
$run=$result|ConvertFrom-Json
if ($CrossParagraph) {
    $saved=Join-Path $run.work (Split-Path $file -Leaf)
    $edited=$app.Presentations.Open($saved,-1,0,0)
    try {
        $table=$edited.Slides.Item(1).Shapes.Item(1).Table
        $text=$table.Cell(1,1).Shape.TextFrame.TextRange
        $red=$text.Characters(1,5).Font
        $blue=$text.Characters(7,3).Font
        $green=$text.Characters(10,3).Font
        if ($text.Text -ne "ALPHA BeZMMA`rTAIL" -or
            $red.Size -ne 24 -or $red.Bold -ne -1 -or $red.Color.RGB -ne 0x0000D0 -or
            $blue.Size -ne 14 -or $blue.Italic -ne -1 -or $blue.Color.RGB -ne 0xC06010 -or
            $green.Size -ne 18 -or $green.Underline -ne -1 -or $green.Color.RGB -ne 0x207000 -or
            $table.Cell(1,2).Shape.TextFrame.TextRange.Text -ne 'Keep') {
            throw 'PowerPoint 重开后的跨段文字、原有区间样式或相邻单元格不符'
        }
        [pscustomobject]@{Saved=$saved;Canvas=$run.screenshot;Text=$text.Text} | ConvertTo-Json -Compress
    } finally { $edited.Close() }
    return
}
if ($SelectionStyle) {
    $saved=Join-Path $run.work (Split-Path $file -Leaf)
    $edited=$app.Presentations.Open($saved,-1,0,0)
    try {
        $table=$edited.Slides.Item(1).Shapes.Item(1).Table
        $text=$table.Cell(1,1).Shape.TextFrame.TextRange
        $p1=$text.Paragraphs(1,1)
        $p2=$text.Paragraphs(2,1)
        if ($text.Text -ne "ALPHA Beta`rGAMMA" -or
            $p1.Characters(1,1).Font.Underline -ne 0 -or
            $p1.Characters(2,4).Font.Underline -ne -1 -or
            $p1.Characters(7,2).Font.Underline -ne -1 -or
            $p1.Characters(9,2).Font.Underline -ne 0 -or
            $p1.Characters(9,2).Font.Size -ne 14 -or
            $p1.Characters(2,4).Font.Color.RGB -ne 0x0000D0 -or
            $p1.Characters(7,2).Font.Color.RGB -ne 0xC06010 -or
            $p2.Characters(1,2).Font.Size -ne 14 -or
            $p2.Characters(3,3).Font.Size -ne 18 -or
            $p2.ParagraphFormat.Alignment -ne 3 -or
            $p2.ParagraphFormat.SpaceBefore -ne 10 -or
            $table.Cell(1,2).Shape.TextFrame.TextRange.Text -ne 'Keep') {
            throw 'PowerPoint 重开后的选区样式、相邻文字或段落格式不符'
        }
        $powerpoint=Join-Path $run.work 'PowerPoint 表格选区样式.png'
        $edited.Slides.Item(1).Export($powerpoint,'PNG',1920,1080)
        [pscustomobject]@{Saved=$saved;Canvas=$run.screenshot;PowerPoint=$powerpoint} | ConvertTo-Json -Compress
    } finally { $edited.Close() }
    return
}
if ($EmptyStyle) {
    $saved=Join-Path $run.work (Split-Path $file -Leaf)
    $edited=$app.Presentations.Open($saved,-1,0,0)
    try {
        $table=$edited.Slides.Item(1).Shapes.Item(1).Table
        $blank=$table.Cell(2,1).Shape.TextFrame
        $input=$table.Cell(2,2).Shape.TextFrame.TextRange
        if ($blank.HasText -ne 0 -or $input.Text -ne '未提交 & 新文字' -or
            $input.Characters(1,1).Font.Color.RGB -ne 0x864C26 -or
            $input.Characters($input.Text.Length,1).Font.Color.RGB -ne 0x864C26 -or $input.Font.Italic -ne -1 -or
            $table.Cell(1,2).Shape.TextFrame.TextRange.Text -ne 'Keep') {
            throw 'PowerPoint 重开后的空格、待提交新文字或相邻格不符'
        }
        $typed=$blank.TextRange.InsertAfter('Typed')
        if ($typed.Font.Size -ne 28 -or $typed.Font.Bold -ne -1) {
            throw "PowerPoint 插入文字未继承格式 $($typed.Font.Size)/$($typed.Font.Bold)"
        }
        [pscustomobject]@{Saved=$saved;Canvas=$run.screenshot;TypedInPowerPoint=$typed.Text;Size=$typed.Font.Size} | ConvertTo-Json -Compress
    } finally { $edited.Close() }
    return
}
if ($Style) {
    $saved=Join-Path $run.work (Split-Path $file -Leaf)
    $edited=$app.Presentations.Open($saved,-1,0,0)
    try {
        $table=$edited.Slides.Item(1).Shapes.Item(1).Table
        $mixed=$table.Cell(1,1).Shape.TextFrame.TextRange
        $alpha=$mixed.Characters(1,5).Font
        $beta=$mixed.Characters(7,4).Font
        $plain=$table.Cell(1,2).Shape.TextFrame.TextRange
        if ($mixed.Text -ne "ALPHA Beta`rGAMMA" -or
            $alpha.Size -ne 30 -or $alpha.Bold -ne -1 -or $alpha.Color.RGB -ne 0x864C18 -or
            $beta.Size -ne 14 -or $beta.Italic -ne -1 -or $beta.Color.RGB -ne 0xC06010 -or
            $mixed.Paragraphs(2,1).ParagraphFormat.Alignment -ne 3 -or
            $mixed.Paragraphs(2,1).ParagraphFormat.SpaceBefore -ne 10 -or
            $plain.Text -ne 'Keep' -or $plain.Font.Name -ne 'Arial' -or $plain.Font.Italic -ne -1 -or
            $table.Rows.Count -ne 2 -or $table.Columns.Count -ne 2 -or
            $table.Cell(2,1).Shape.TextFrame.TextRange.Text -ne 'Merged' -or
            [Math]::Abs($table.Cell(2,1).Shape.Width - 600) -gt 0.1) {
            throw 'PowerPoint 重开后的选区样式、同格相邻文字、行列或合并范围不符'
        }
        $powerpoint=Join-Path $run.work 'PowerPoint 表格区间样式.png'
        $edited.Slides.Item(1).Export($powerpoint,'PNG',1920,1080)
        [pscustomobject]@{Saved=$saved;Canvas=$run.screenshot;PowerPoint=$powerpoint} | ConvertTo-Json -Compress
    } finally { $edited.Close() }
    return
}
$cleared=$app.Presentations.Open((Join-Path $run.work ('删除区间'+[IO.Path]::GetExtension($file))),-1,0,0)
try {
    $remaining=$cleared.Slides.Item(1).Shapes.Item(1).Table.Cell(1,1).Shape.TextFrame.TextRange.Text
    if ($remaining -ne " Beta2`rΔMMA") { throw "删除区间保存后其余文字异常 $file" }
} finally { $cleared.Close() }
$edited=$app.Presentations.Open((Join-Path $run.work (Split-Path $file -Leaf)),-1,0,0)
try {
    $table=$edited.Slides.Item(1).Shapes.Item(1).Table
    $mixed=$table.Cell(1,1).Shape.TextFrame.TextRange
    $beta=$mixed.Paragraphs(1,1).Text.IndexOf('Beta2')+1
    if ($mixed.Text -ne "ALPHA+🚀 Beta2`rΔMMA" -or
        $mixed.Characters(1,5).Font.Size -ne 24 -or $mixed.Characters(1,5).Font.Bold -ne -1 -or
        $mixed.Characters(1,5).Font.Color.RGB -ne 0x0000D0 -or
        $mixed.Characters($beta,5).Font.Size -ne 14 -or $mixed.Characters($beta,5).Font.Italic -ne -1 -or
        $mixed.Characters($beta,5).Font.Color.RGB -ne 0xC06010 -or
        $mixed.Paragraphs(2,1).ParagraphFormat.Alignment -ne 3 -or
        $mixed.Paragraphs(2,1).Font.Underline -ne -1 -or
        $mixed.Paragraphs(2,1).Font.Color.RGB -ne 0x207000 -or
        [Math]::Abs($mixed.Paragraphs(2,1).ParagraphFormat.SpaceBefore-10) -gt 0.05 -or
        $table.Cell(1,2).Shape.TextFrame.TextRange.Text -ne 'Updated') {
        throw "重开时，已编辑文本或邻格原有格式与预期不一致 $file"
    }
} finally { $edited.Close() }
$result
