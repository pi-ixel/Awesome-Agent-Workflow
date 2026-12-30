param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$Edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '面板查找替换.pptx'
$app = New-Object -ComObject PowerPoint.Application
$doc = $app.Presentations.Add(0)
try {
    $first = $doc.Slides.Add(1,12)
    $second = $doc.Slides.Add(2,12)
    $title = $first.Shapes.AddTextbox(1,48,70,500,60).TextFrame.TextRange
    $title.Text = '中文 Item item Items'
    $title.Characters(4,2).Font.Bold = -1
    $first.Shapes.AddShape(1,48,160,250,70).TextFrame.TextRange.Text = 'Item'
    $table = $first.Shapes.AddTable(1,2,48,280,500,70).Table
    $table.Cell(1,1).Shape.TextFrame.TextRange.Text = 'Item Item'
    $table.Cell(1,2).Shape.TextFrame.TextRange.Text = '原样保留'
    $second.Shapes.AddTextbox(1,48,60,500,60).TextFrame.TextRange.Text = 'Item'
    $second.NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text = '备注 Item'
    $doc.SaveAs($sample,24)
} finally { $doc.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
foreach ($mode in '--find','--find-read-only') {
    node (Join-Path $PSScriptRoot 'verify-desktop-editor.cjs') $sample $Edge $mode
    if ($LASTEXITCODE) { throw "$mode 查找替换回归失败" }
    if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '样本原件被修改' }
}
