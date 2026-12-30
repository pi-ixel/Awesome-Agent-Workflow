param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
  $page=$deck.Slides.Add(1,12)
  $frame=$page.Shapes.AddTable(4,5,72,72,570,205)
  $frame.Name='交付跟踪'
  $table=$frame.Table
  $widths=@(120,160,100,100,90)
  $heights=@(50,64,58,33)
  for ($i=0; $i -lt $widths.Count; $i++) { $table.Columns.Item($i + 1).Width=$widths[$i] }
  for ($i=0; $i -lt $heights.Count; $i++) { $table.Rows.Item($i + 1).Height=$heights[$i] }
  $table.Cell(1,1).Merge($table.Cell(2,2))
  $table.Cell(3,3).Merge($table.Cell(3,4))
  foreach($rc in @(@(1,1,'总览'),@(1,3,'进度'),@(1,5,'负责人'),@(2,3,'第一步'),@(3,2,'风险'),@(3,3,'进行中'),@(4,1,'下一步'))) {
    $cell=$table.Cell([int]$rc[0],[int]$rc[1])
    $cell.Shape.TextFrame.TextRange.Text=$rc[2]
    $cell.Shape.TextFrame.TextRange.Font.Size=18
    $cell.Shape.Fill.ForeColor.RGB=0xECE8DD
    $cell.Shape.TextFrame.TextRange.Font.Color.RGB=0x302010
  }
  $deck.SaveAs((Join-Path $dir 'grid.pptx'),24)
} finally { $deck.Close() }

$sample=Join-Path $dir 'grid.pptx'
$hash=(Get-FileHash -LiteralPath $sample).Hash
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'table-grid'
if ($LASTEXITCODE) { throw '表格结构交互验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '表格样本原件发生变化' }
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work 'grid.pptx'
$saved=$app.Presentations.Open($edited,-1,0,0)
try {
    $page=$saved.Slides.Item(1)
    $table=$page.Shapes.Item('交付跟踪').Table
    if ($table.Rows.Count -ne 4 -or $table.Columns.Count -ne 5) { throw 'PowerPoint 未读回行列数' }
    $anchor=$table.Cell(1,1).Shape
    if ($anchor.Width -ne 250 -or $anchor.Height -ne 114 -or $anchor.TextFrame.TextRange.Text -ne '总览') {
        throw '跨行跨列的合并区或起点内容丢失'
    }
    if ($anchor.Fill.ForeColor.RGB -ne 0xECE8DD) { throw '起始格的原有颜色丢失' }
    if ($table.Cell(2,3).Shape.TextFrame.TextRange.Text -ne '第一步' -or
        $table.Cell(3,3).Shape.TextFrame.TextRange.Text -ne '进行中' -or $table.Cell(3,3).Shape.Width -ne 200) {
        throw '既有单元格内容或第二个合并区变化'
    }
    $page.Export((Join-Path $dir 'reference-1.png'),'PNG',1280,720)
} finally { $saved.Close() }
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $edited $dir $edge 'table-grid-preview'
if ($LASTEXITCODE) { throw '保存后的表格颜色对照失败' }
$result
