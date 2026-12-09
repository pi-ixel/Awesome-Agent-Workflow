param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$Nudge)
$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $directory '组合与表格.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $first = $slide.Shapes.AddShape(1, 300, 180, 60, 80)
    $first.Name = '组合成员甲'
    $second = $slide.Shapes.AddShape(1, 365, 185, 45, 60)
    $second.Name = '组合成员乙'
    $group = $slide.Shapes.Range(@($first.Name, $second.Name)).Group()
    $group.Name = '组合'
    $table = $slide.Shapes.AddTable(2, 2, 65, 280, 160, 92)
    $table.Name = '原表格'
    $table.Table.Cell(1, 1).Shape.TextFrame.TextRange.Text = '表格文字'
    $shape = $slide.Shapes.AddShape(1, 675, 80, 100, 60)
    $shape.Name = '独立矩形'
    $ids = $table.Id, $group.Id, $shape.Id
    $nativeWidths = $table.Width, $group.Width, $shape.Width
    $nativeHeights = $table.Height, $group.Height, $shape.Height
    $nativePositions = @($table, $group, $shape) | ForEach-Object { ,@($_.Left, $_.Top) }
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$mode = if ($Nudge) { 'nudge-mixed' } else { 'arrange-mixed' }
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $directory $edge $mode
if ($LASTEXITCODE) { throw '组合与表格画布对齐验收失败' }
$result = $result | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '原样本发生变化' }
$document = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $slide = $document.Slides.Item(1)
    $table = $slide.Shapes.Item('原表格')
    $group = $slide.Shapes.Item('组合')
    $shape = $slide.Shapes.Item('独立矩形')
    $objects = $table, $group, $shape
    for ($i = 0; $i -lt $objects.Count; $i++) {
        $item = $objects[$i]
        $positionMatches = if ($Nudge) {
            [Math]::Abs($item.Left - $nativePositions[$i][0] - 0.75) -lt 0.001 -and
            [Math]::Abs($item.Top - $nativePositions[$i][1] - 7.5) -lt 0.001
        } else { $item.Top -eq 80 }
        if ($item.Id -ne $ids[$i] -or !$positionMatches -or
            [Math]::Abs($item.Width - $nativeWidths[$i]) -gt 0.001 -or
            [Math]::Abs($item.Height - $nativeHeights[$i]) -gt 0.001) {
            throw "PowerPoint 重开后对象标识或坐标异常 $($item.Name)"
        }
    }
    if (!$Nudge -and [Math]::Abs(($group.Left - $table.Left - $table.Width) - ($shape.Left - $group.Left - $group.Width)) -gt 0.001) {
        throw 'PowerPoint 重开后对象间距不相等'
    }
    if ($group.GroupItems.Count -ne 2 -or $table.Table.Cell(1, 1).Shape.TextFrame.TextRange.Text -ne '表格文字') {
        throw '组合成员或表格文字发生变化'
    }
} finally { $document.Close() }
$result | ConvertTo-Json -Compress
