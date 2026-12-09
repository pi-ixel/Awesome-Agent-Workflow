param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir 'TemplateTables.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $master = $deck.SlideMaster
    $layout = $master.CustomLayouts.Item(2)
    $old = $master.Shapes.AddTable(2,2,25,150,200,85)
    $old.Name = 'NativeMasterTable'
    $old.Table.Cell(1,1).Shape.TextFrame2.TextRange.Text = 'Original'
    $old = $layout.Shapes.AddTable(2,2,530,260,220,90)
    $old.Name = 'NativeLayoutTable'
    $old.Table.Cell(1,1).Shape.TextFrame2.TextRange.Text = 'Keep layout'
    $null = $deck.Slides.AddSlide(1,$layout)
    $deck.SaveAs($sample,24)
} finally {$deck.Close()}
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge template-tables
if ($LASTEXITCODE) { throw '模板表格编辑验证失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '原件提前写入' }
$state = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($state.saved,-1,0,0)
try {
    $slide = $deck.Slides.Item(1)
    $master = @($slide.Master.Shapes | Where-Object {$_.HasTable -eq -1})
    $layout = @($slide.CustomLayout.Shapes | Where-Object {$_.HasTable -eq -1})
    if ($master.Count -ne 1 -or $layout.Count -ne 2) { throw '母版或版式表格数量不符' }
    $newMaster = $master[0]
    $newLayout = $layout | Where-Object {$_.Name -ne 'NativeLayoutTable'} | Select-Object -First 1
    if ($newMaster.Name -ne 'ReviewTable' -or $newMaster.Table.Rows.Count -ne 2 -or
        $newMaster.Table.Columns.Count -ne 2 -or
        [Math]::Abs($newMaster.Table.Columns.Item(1).Width - 120) -gt 0.05 -or
        [Math]::Abs($newMaster.Table.Columns.Item(2).Width - 180) -gt 0.05 -or
        $newMaster.Table.Cell(1,1).Shape.TextFrame2.TextRange.Text -ne 'Approved <QA>' -or
        $newMaster.Table.Cell(2,1).Shape.TextFrame2.TextRange.Text -notmatch '^Reviewed\r?\nNext$|^Reviewed\rNext$' -or
        $newMaster.Table.Cell(2,2).Shape.TextFrame2.TextRange.Text -ne 'Ready') { throw '母版原生表格不符' }
    if ($newLayout.Table.Rows.Count -ne 2 -or $newLayout.Table.Columns.Count -ne 3 -or
        [Math]::Abs($newLayout.Left - 120) -gt 0.05 -or
        [Math]::Abs($newLayout.Top - 310) -gt 0.05 -or
        [Math]::Abs($newLayout.Table.Columns.Item(3).Width - 120) -gt 0.05 -or
        $newLayout.Table.Cell(1,1).Shape.TextFrame2.TextRange.Text -ne 'New layout' -or
        $newLayout.Table.Cell(2,3).Shape.TextFrame2.TextRange.Text -ne 'QA & Ops' -or
        [Math]::Abs($newLayout.Table.Rows.Item(2).Height - 50) -gt 0.05) { throw '版式原生表格尺寸或位置不符' }
} finally {$deck.Close()}
$result
