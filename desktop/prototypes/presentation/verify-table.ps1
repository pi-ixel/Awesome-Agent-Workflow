param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory -ErrorAction Stop).FullName
$modern=Join-Path $dir '交付表格.pptx'
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    $page=$deck.Slides.Add(1,12)
    $frame=$page.Shapes.AddTable(3,3,72,72,480,180)
    $frame.Name='交付表格'
    $table=$frame.Table
    $table.Columns.Item(1).Width=120
    $table.Columns.Item(2).Width=160
    $table.Columns.Item(3).Width=200
    $table.Cell(1,1).Merge($table.Cell(1,2))
    foreach($rc in @(@(1,1,'交付汇总'),@(1,3,'负责人'),@(2,1,'调研'),@(2,2,'待验收'),@(3,1,'开发'))) {
        $cell=$table.Cell([int]$rc[0],[int]$rc[1])
        $cell.Shape.TextFrame.TextRange.Text=$rc[2]
        $cell.Shape.TextFrame.TextRange.Font.Size=18
        $cell.Shape.Fill.ForeColor.RGB=0xECE8DD
        $cell.Shape.TextFrame.TextRange.Font.Color.RGB=0x302010
    }
    $deck.SaveAs($modern,24)
} finally { $deck.Close() }
$original=$modern
$hash=(Get-FileHash -LiteralPath $original).Hash
$reference=$app.Presentations.Open($original,-1,0,0)
try {
    $reference.Slides.Item(1).Export((Join-Path $dir 'reference-1.png'),'PNG',[int]$reference.PageSetup.SlideWidth,[int]$reference.PageSetup.SlideHeight)
} finally { $reference.Close() }
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$run=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $original $dir $edge table
if ($LASTEXITCODE) { throw '浏览器表格验证失败' }
$result=$run|ConvertFrom-Json
$saved=Join-Path $result.work (Split-Path -Leaf $original)
if ((Get-FileHash -LiteralPath $original).Hash -ne $hash) { throw '样本原件发生变化' }
$deck=$app.Presentations.Open($saved,-1,0,0)
try {
    $table=$deck.Slides.Item(1).Shapes.Item('交付表格').Table
    if ($table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '已验收 & 复核') {throw '目标内容不匹配'}
    if ($table.Cell(3,3).Shape.TextFrame.TextRange.Text -ne '补录') {throw '空白格写入失败'}
    if ($table.Cell(2,1).Shape.TextFrame.TextRange.Text -ne '调研') {throw '邻格内容变化'}
    if ($table.Cell(1,1).Shape.Width -ne 280 -or $table.Cell(1,1).Shape.TextFrame.TextRange.Text -ne '交付汇总') {throw '合并区变化'}
    if ($table.Rows.Count -ne 3 -or $table.Columns.Count -ne 3 -or $table.Rows.Item(1).Height -ne 60 -or $table.Columns.Item(2).Width -ne 160) {throw '行列尺寸变化'}
    "$saved 已独立确认目标格、空白格、邻格、合并区和行列尺寸。"
} finally { $deck.Close() }
