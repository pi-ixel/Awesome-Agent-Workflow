param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '反向数值轴.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $types = 51, 57, 65, 1
    for ($index = 0; $index -lt $types.Count; $index++) {
        $slide = $deck.Slides.Add($index + 1, 12)
        $chart = $slide.Shapes.AddChart($types[$index], 64, 54, 620, 380).Chart
        $axis = $chart.Axes(2)
        $axis.MinimumScale = 0
        $axis.MaximumScale = 10
        $axis.MajorUnit = 2
        $axis.HasMajorGridlines = $true
        $axis.ReversePlotOrder = ($index % 2 -eq 1)
    }
    $null = $deck.Slides.Add(5, 12)
    $hiddenSlide = $deck.Slides.Add(6, 12)
    $hiddenChart = $hiddenSlide.Shapes.AddChart(57, 64, 54, 620, 380).Chart
    $hiddenAxis = $hiddenChart.Axes(2)
    $hiddenAxis.MinimumScale = 0
    $hiddenAxis.MaximumScale = 10
    $hiddenAxis.MajorUnit = 2
    $hiddenAxis.HasMajorGridlines = $true
    $hiddenAxis.ReversePlotOrder = $true
    $hiddenAxis.TickLabelPosition = -4142
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $source).Hash
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-value-direction'
if ($LASTEXITCODE) { throw '图表数值轴方向验收失败' }
$result = $result | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件被修改' }
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    for ($index = 0; $index -lt 5; $index++) {
        $slide = $deck.Slides.Item($index + 1)
        $chart = $slide.Shapes.Item(1).Chart
        $axis = $chart.Axes(2)
        if ([bool]$axis.ReversePlotOrder -ne ($index % 2 -eq 0)) {
            throw "PowerPoint 重开后第 $($index+1) 页的数值轴方向不符"
        }
        if ($axis.MinimumScale -ne 0 -or $axis.MaximumScale -ne 10 -or $axis.MajorUnit -ne 2) {
            throw "PowerPoint 重开后第 $($index+1) 页的数值轴范围不符"
        }
        $number = $index + 1
        $geometry = $result.geometry.PSObject.Properties[[string]$number].Value
        if ($geometry) {
            $series = $chart.SeriesCollection(1)
            $point = $series.Points(1)
            $plot = $chart.PlotArea
            $span = $plot.InsideHeight
            $fraction = switch ($number) {
                2 { $point.Width / $plot.InsideWidth }
                3 { ($series.Points(2).Top - $point.Top) / $span }
                default { $point.Height / $span }
            }
            if ([Math]::Abs($fraction - $geometry.fraction) -gt 0.005) {
                throw "第 $number 页的轴内数据长度不符：PowerPoint $fraction，画布 $($geometry.fraction)"
            }
            if ($number -ne 3) {
                $horizontal = $number -eq 2
                $start = if ($horizontal) { $point.Left } else { $point.Top }
                $extent = if ($horizontal) { $point.Width } else { $point.Height }
                $center = if ($horizontal) {
                    $plot.InsideLeft + $plot.InsideWidth / 2
                } else {
                    $plot.InsideTop + $span / 2
                }
                $startsBeforeCenter = $start + $extent / 2 -lt $center
                if ($startsBeforeCenter -ne ($geometry.direction -gt 0)) {
                    throw "第 $number 页的柱条从错误一侧开始绘制"
                }
            }
        }
        $slide.Export((Join-Path $dir "PowerPoint-$($index+1).png"), 'PNG', 960, 540)
    }
    $hiddenAxis = $deck.Slides.Item(6).Shapes.Item(1).Chart.Axes(2)
    if ($hiddenAxis.TickLabelPosition -ne -4142 -or !$hiddenAxis.HasMajorGridlines -or !$hiddenAxis.ReversePlotOrder) {
        throw 'PowerPoint 重开后未保留隐藏标签、反向轴或网格线'
    }
} finally { $deck.Close() }
$before = [IO.Compression.ZipFile]::OpenRead($source)
$after = [IO.Compression.ZipFile]::OpenRead($result.saved)
try {
    foreach ($entry in $before.Entries) {
        if ($entry.FullName -notmatch '^ppt/embeddings/') { continue }
        $next = $after.GetEntry($entry.FullName)
        if (!$next -or $next.Length -ne $entry.Length -or $next.Crc32 -ne $entry.Crc32) {
            throw "坐标轴编辑改动了已有工作簿：$($entry.FullName)"
        }
    }
} finally {
    $after.Dispose()
    $before.Dispose()
}
[pscustomobject]@{ Saved = $result.saved; Images = $dir } | ConvertTo-Json -Compress
