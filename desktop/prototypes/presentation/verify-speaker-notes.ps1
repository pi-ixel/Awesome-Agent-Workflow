param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '原有备注.pptx'
$clean = Join-Path $dir '没有备注母版.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$exe = if ($env:AAW_SLIDES_EXE) { $env:AAW_SLIDES_EXE } else { Join-Path $PSScriptRoot 'target/release/aaw-slides.exe' }
$app = New-Object -ComObject PowerPoint.Application
function Get-NotesShape($slide) {
    $placeholders = $slide.NotesPage.Shapes.Placeholders
    for ($index = 1; $index -le $placeholders.Count; $index++) {
        $shape = $placeholders.Item($index)
        if ($shape.PlaceholderFormat.Type -eq 2) { return $shape }
    }
    throw '没有找到 PowerPoint 原生备注占位符'
}
$deck = $app.Presentations.Add(0)
try {
    foreach ($title in '原文第一张', '原文第二张') {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $textbox = $slide.Shapes.AddTextbox(1, 50, 100, 400, 60)
        $textbox.TextFrame.TextRange.Text = $title
    }
    $notes = (Get-NotesShape $deck.Slides.Item(1)).TextFrame.TextRange
    $notes.Text = "保留首段`r原始次段"
    $notes.Paragraphs(1, 1).Font.Bold = -1
    $ending = $notes.Paragraphs(2, 1).Characters(3, 2).Font
    $ending.Italic = -1
    $ending.Color.RGB = 0x905830
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
& $exe create $clean | Out-Null
if ($LASTEXITCODE) { throw '无法创建无备注母版的演示文稿' }
foreach ($sample in @(@($source, 'speaker-notes'), @($clean, 'speaker-notes-clean'), @($source, 'speaker-notes-rich'))) {
    $hash = (Get-FileHash -LiteralPath $sample[0]).Hash
    $report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample[0] $dir $edge $sample[1]
    if ($LASTEXITCODE) { throw "备注原型验收失败 $($sample[1])" }
    $result = $report | ConvertFrom-Json
    if ((Get-FileHash -LiteralPath $sample[0]).Hash -ne $hash) { throw '样本原件发生变化' }
    $opened = $app.Presentations.Open($result.saved, -1, 0, 0)
    try {
        $notes = (Get-NotesShape $opened.Slides.Item(1)).TextFrame.TextRange
        if (($notes.Text -replace "`r`n?","`n") -cne $result.editedNote) { throw 'PowerPoint 重开后备注正文不一致' }
        if ($sample[1] -eq 'speaker-notes-rich') {
            $rich = (Get-NotesShape $opened.Slides.Item(1)).TextFrame2.TextRange
            $first = $rich.Paragraphs(1, 1)
            $second = $rich.Paragraphs(2, 1)
            if ($first.Characters(1, 2).Font.Italic -ne 0 -or $first.Characters(3, 2).Font.Italic -ne -1) {
                throw '备注选区的斜体范围不一致'
            }
            $highlighted = $second.Characters(1, 2).Font
            $rest = $second.Characters(3, 2).Font
            if ($highlighted.Bold -ne -1 -or $highlighted.Highlight.ObjectThemeColor -ne 5 -or
                $rest.Italic -ne -1 -or $rest.Fill.ForeColor.RGB -ne 0x905830 -or $rest.Highlight.RGB -ne 0) {
                throw '重开后备注的高亮、加粗或其余文字的格式不一致'
            }
        }
        if ($sample[1] -eq 'speaker-notes') {
            if ($notes.Paragraphs(1, 1).Font.Bold -ne -1) { throw '未修改段落的加粗样式丢失' }
            if ((Get-NotesShape $opened.Slides.Item(2)).TextFrame.TextRange.Text -cne 'CLI 新增备注') {
                throw '无法从 PowerPoint 读到 CLI 新增备注'
            }
            for ($i = 1; $i -le 2; $i++) {
                $slide = $opened.Slides.Item($i)
                if ($slide.Shapes.Count -ne 1 -or $slide.Shapes.Item(1).TextFrame.TextRange.Text -cne @('原文第一张','原文第二张')[$i - 1]) {
                    throw "第 $i 张幻灯片内容发生变化"
                }
            }
        }
    } finally { $opened.Close() }
    $report
}
