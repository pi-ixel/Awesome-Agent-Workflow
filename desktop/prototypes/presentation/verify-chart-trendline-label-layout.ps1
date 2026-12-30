param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '标签位置.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $cases = foreach ($kind in 51, 57, 65, 1, 74, 15) {
        foreach ($direction in 'up', 'down', 'flat') {
            $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
            $chart = $slide.Shapes.AddChart($kind, 64, 54, 620, 380).Chart
            $chart.HasLegend = $false
            while ($chart.SeriesCollection().Count -gt 1) {
                $null = $chart.SeriesCollection(2).Delete()
            }
            $series = $chart.SeriesCollection(1)
            $series.XValues = [double[]]@(1, 2, 3, 4, 5)
            $values = switch ($direction) {
                'up' { 5, 7, 9, 11, 13 }
                'down' { 13, 11, 9, 7, 5 }
                'flat' { 9, 9, 9, 9, 9 }
            }
            $series.Values = [double[]]$values
            $chart.Axes(2).MinimumScale = 0
            $chart.Axes(2).MaximumScale = 20
            if ($kind -in 74, 15) {
                $chart.Axes(1).MinimumScale = 0
                $chart.Axes(1).MaximumScale = 6
            }
            if ($kind -eq 15) {
                $series.BubbleSizes = '{1,2,1,2,1}'
                $chart.ChartGroups(1).BubbleScale = 35
            }
            $trend = $series.Trendlines().Add(-4132)
            $trend.DisplayEquation = $true
            if ($direction -ne 'flat') { $trend.DisplayRSquared = $true }
            $label = $trend.DataLabel
            $plot = $chart.PlotArea
            $valueFraction = $values[-1] / 20
            $xFraction = switch ($kind) {
                57 { $valueFraction }
                1 { 1 }
                { $_ -in 74, 15 } { 5 / 6 }
                default { 0.9 }
            }
            $yFraction = if ($kind -eq 57) { 0.1 } else { 1 - $valueFraction }
            $endpoint = @(
                ($plot.InsideLeft + $plot.InsideWidth * $xFraction),
                ($plot.InsideTop + $plot.InsideHeight * $yFraction)
            )
            @{
                Page = $slide.SlideIndex; Kind = $kind; Direction = $direction
                Endpoint = $endpoint; FontSize = $label.Font.Size
                Label = @($label.Left, $label.Top, $label.Width, $label.Height)
            }
        }
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
$cases | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $dir 'geometry.json') -Encoding utf8NoBOM
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-trendline-label-layout
if ($LASTEXITCODE) { throw '趋势线标签布局回归失败' }
$report
