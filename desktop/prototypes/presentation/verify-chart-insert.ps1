param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$OfficeCli,
    [switch]$Stacked
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '原始空白.pptx'
$oracle = Join-Path $dir 'OfficeCLI 新图表.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$exe = if ($env:AAW_SLIDES_EXE) { $env:AAW_SLIDES_EXE } else { Join-Path $PSScriptRoot 'target/release/aaw-slides.exe' }
& $exe create $source | Out-Null
if ($LASTEXITCODE) { throw '创建空白样本失败' }
$hash = (Get-FileHash -LiteralPath $source).Hash
Copy-Item -LiteralPath $source -Destination $oracle
$barType = if ($Stacked) { 'barStacked' } else { 'bar' }
$columnType = if ($Stacked) { 53 } else { 51 }
$lineTypes = if ($Stacked) { @(64,67) } else { @(4,65) }
$mode = if ($Stacked) { 'chart-stacked-insert' } else { 'chart-insert' }
& $OfficeCli add $oracle '/slide[1]' --type chart --prop "chartType=$barType" --prop 'name=验收进展' --prop 'title=交付 & 验收' --prop 'categories=调研,开发,验收' --prop 'data=计划:4,6,5;完成:3,4,7' --prop 'x=90pt' --prop 'y=55pt' --prop 'width=450pt' --prop 'height=315pt' --prop 'colors=9CB6CC,295B87' --prop 'legend=bottom' --prop 'axisMin=0' --prop 'axisMax=12' --prop 'majorUnit=2' | Out-Null
if ($LASTEXITCODE) { throw '创建 OfficeCLI 对照失败' }
& $OfficeCli close $oracle | Out-Null

$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
if ($LASTEXITCODE) { throw '新图表画布验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '样本原件被写入' }
$report = $report | ConvertFrom-Json

function Read-Bar($frame) {
    $chart = $frame.Chart
    $series = $chart.SeriesCollection()
    $axis = $chart.Axes(2)
    [pscustomobject]@{
        Kind = [int]$chart.ChartType
        Name = $frame.Name
        Title = $chart.ChartTitle.Text
        Frame = @($frame.Left, $frame.Top, $frame.Width, $frame.Height)
        Categories = @($series.Item(1).XValues)
        Names = @($series.Item(1).Name,$series.Item(2).Name)
        Values = @(@($series.Item(1).Values),@($series.Item(2).Values))
        Colors = @($series.Item(1).Format.Fill.ForeColor.RGB,$series.Item(2).Format.Fill.ForeColor.RGB)
        Axis = @($axis.MinimumScale,$axis.MaximumScale,$axis.MajorUnit)
        Legend = [int]$chart.Legend.Position
    }
}
$app = New-Object -ComObject PowerPoint.Application
$comparison = $app.Presentations.Open($oracle,-1,0,0)
try { $expected = Read-Bar $comparison.Slides.Item(1).Shapes.Item(1) } finally { $comparison.Close() }
$reopened = $app.Presentations.Open($report.saved,-1,0,0)
try {
    if ($reopened.Slides.Count -ne 2) { throw '复制页未保存' }
    $shapes = $reopened.Slides.Item(1).Shapes
    $copy = $reopened.Slides.Item(2).Shapes
    if ($shapes.Count -ne 3 -or $copy.Count -ne 3) { throw '保存后任一页的图表数量不符' }
    $actual = Read-Bar $shapes.Item(1)
    if (($actual | ConvertTo-Json -Depth 6 -Compress) -cne ($expected | ConvertTo-Json -Depth 6 -Compress)) {
        throw "新条形图与 OfficeCLI 对照不同：`n$($actual | ConvertTo-Json -Depth 5)`n$($expected | ConvertTo-Json -Depth 5)"
    }
    $column = $shapes.Item(2).Chart
    if ($column.ChartType -ne $columnType -or ($column.SeriesCollection(1).Values -join ',') -cne '22,6,5' -or
        ($copy.Item(2).Chart.SeriesCollection(1).Values -join ',') -cne '11,6,5') {
        throw '原页与复制页的柱形图数据不独立'
    }
    $line = $shapes.Item(3).Chart
    if ($line.ChartType -notin $lineTypes -or $line.ChartTitle.Text -cne '趋势' -or $line.HasLegend) {
        throw '折线图的原生属性不正确'
    }
    if ($Stacked) {
        $series = $line.SeriesCollection(1)
        if ($series.MarkerStyle -ne 2 -or $series.MarkerSize -ne 8 -or
            $series.MarkerBackgroundColor -ne 0x336699 -or !$series.Smooth) {
            throw 'CLI 新建的折线标记或平滑曲线未保存'
        }
        if (!$series.HasDataLabels -or !$series.DataLabels().ShowValue) {
            throw 'CLI 新建的折线数据标签未保存'
        }
        if ($line.SeriesCollection(2).Points(1).DataLabel.Text -cne '趋势起点') {
            throw 'CLI 新建图表的单点标签未保存'
        }
        if ($line.Axes(1).AxisTitle.Text -cne '月份' -or $line.Axes(2).AxisTitle.Text -cne '完成率' -or
            $line.Axes(2).TickLabels.NumberFormat -cne '0.0%') {
            throw 'CLI 新建图表的坐标轴标题或数字格式未保存'
        }
    }
} finally { $reopened.Close() }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($report.saved)
try {
    $embeddings = @($zip.Entries | Where-Object FullName -like 'ppt/embeddings/*.xlsx')
    if ($embeddings.Count -ne 6) { throw '未生成六个独立的内嵌工作簿' }
    $paths = @()
    foreach ($entry in $embeddings) {
        $path = Join-Path $dir $entry.Name
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entry,$path)
        $paths += $path
    }
} finally { $zip.Dispose() }
$appExcel = New-Object -ComObject Excel.Application
$appExcel.DisplayAlerts = $false
try {
    $firstValues = foreach ($path in $paths) {
        $book = $appExcel.Workbooks.Open($path,0,$true)
        try { $book.Worksheets.Item(1).Cells.Item(2,2).Value2 } finally { $book.Close($false) }
    }
    if (@($firstValues | Where-Object {$_ -eq 22}).Count -ne 1 -or
        @($firstValues | Where-Object {$_ -eq 11}).Count -ne 1) {
        throw '内嵌工作簿中的原页和复制页数值不独立'
    }
} finally { $appExcel.Quit() }
[pscustomobject]@{Saved=$report.saved; Canvas=$report.canvas; OfficeCli=$oracle; Workbooks=$embeddings.Count} | ConvertTo-Json -Compress
