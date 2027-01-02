param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '趋势线.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $configurations = @(
        @{ Type = -4132; X = @(1, 2, 3, 4, 5); Y = @(3, 5, 7, 9, 11) },
        @{ Type = 5; X = @(1, 2, 3, 4, 5); Y = @(2, 4, 8, 16, 32) },
        @{ Type = -4133; X = @(1, 2, 4, 8, 16); Y = @(1, 3, 5, 7, 9) },
        @{ Type = 3; X = @(1, 2, 3, 4, 5); Y = @(1, 4, 9, 16, 25) },
        @{ Type = 4; X = @(1, 2, 3, 4, 5); Y = @(1, 8, 27, 64, 125) },
        @{ Type = 6; X = @(1, 2, 3, 4, 5); Y = @(2, 4, 6, 8, 10) }
    )
    foreach ($entry in $configurations) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart(74, 64, 54, 620, 380).Chart
        while ($chart.SeriesCollection().Count -gt 1) {
            $null = $chart.SeriesCollection(2).Delete()
        }
        $series = $chart.SeriesCollection(1)
        $series.XValues = [double[]]$entry.X
        $series.Values = [double[]]$entry.Y
        $chart.Axes(1).MinimumScale = 0
        $chart.Axes(1).MaximumScale = 20
        $chart.Axes(2).MinimumScale = 0
        $chart.Axes(2).MaximumScale = 140
        if ($entry.Type -eq 3) {
            $curve = $series.Trendlines().Add($entry.Type, 2)
        } elseif ($entry.Type -eq 6) {
            $curve = $series.Trendlines().Add($entry.Type, [Type]::Missing, 3)
        } else {
            $curve = $series.Trendlines().Add($entry.Type)
        }
        $curve.Format.Line.ForeColor.RGB = 255
        $curve.Format.Line.Weight = 2
        if ($entry.Type -in 5, -4133, 3, 4) {
            $curve.DisplayEquation = $true
            $curve.DisplayRSquared = $true
        }
    }
    foreach ($kind in 51, 57, 1) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart($kind, 64, 54, 620, 380).Chart
        while ($chart.SeriesCollection().Count -gt 1) {
            $null = $chart.SeriesCollection(2).Delete()
        }
        $series = $chart.SeriesCollection(1)
        $series.XValues = [string[]]@('一', '二', '三', '四')
        $series.Values = [double[]]@(3, 5, 7, 9)
        $curve = $series.Trendlines().Add(-4132)
        $curve.Forward = 1
    }
    foreach ($case in 'manual', 'custom', 'origin') {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart(74, 64, 54, 620, 380).Chart
        while ($chart.SeriesCollection().Count -gt 1) {
            $null = $chart.SeriesCollection(2).Delete()
        }
        $series = $chart.SeriesCollection(1)
        $series.XValues = [double[]]@(1, 2, 3, 4, 5)
        $series.Values = [double[]]@(1, 4, 8, 15, 24)
        $curve = $series.Trendlines().Add(-4132)
        if ($case -eq 'origin') { $curve.Intercept = 0 }
        $curve.DisplayEquation = $true
        $curve.DisplayRSquared = $true
        if ($case -eq 'manual') {
            $curve.DataLabel.NumberFormat = '0.000'
            $curve.DataLabel.Font.Size = 16
            $curve.DataLabel.Left = 300
            $curve.DataLabel.Top = 150
        }
        if ($case -eq 'custom') { $curve.DataLabel.Text = 'Native custom formula label' }
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }

$sourceHash = (Get-FileHash -LiteralPath $source).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-trendlines
if ($LASTEXITCODE) { throw '趋势线回归失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $sourceHash) { throw '原件已发生变化' }
$saved = ($report | ConvertFrom-Json).saved
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    $edited = $deck.Slides.Item(1).Shapes.Item(1).Chart.SeriesCollection(1).Trendlines(1)
    if ($edited.Type -ne 3 -or $edited.Order -ne 3 -or $edited.Forward -ne 2 -or
        !$edited.DisplayEquation -or !$edited.DisplayRSquared) {
        throw 'PowerPoint 重开后的趋势线类型、阶数或预测长度不符'
    }
    foreach ($slide in $deck.Slides) {
        if ($slide.Shapes.Item(1).Chart.SeriesCollection(1).Trendlines().Count -ne 1) {
            throw "PowerPoint 重开第 $($slide.SlideIndex) 页未保留趋势线"
        }
    }
} finally { $deck.Close() }
$report
