param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '误差线.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
$visuals = @()
try {
    foreach ($kind in 51, 57, 65, 74) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart($kind, 64, 54, 620, 380).Chart
        $chart.SeriesCollection(1).ErrorBar(1, 1, 1, 2)
    }
    foreach ($mode in -4155, 4) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart(51, 64, 54, 620, 380).Chart
        $chart.SeriesCollection(3).Delete()
        $chart.SeriesCollection(2).Values = [double[]]@(16, 16, 16)
        $chart.SeriesCollection(2).XValues = [string[]]@('A', 'B', 'C')
        $series = $chart.SeriesCollection(1)
        $series.Values = [double[]]@(4, 8, 12)
        $series.XValues = [string[]]@('A', 'B', 'C')
        $chart.Axes(2).MinimumScale = 0
        $chart.Axes(2).MaximumScale = 24
        $null = $series.ErrorBar(1, 1, $mode, 1)
    }
    $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
    $chart = $slide.Shapes.AddChart(51, 64, 54, 620, 380).Chart
    $chart.Axes(2).MinimumScale = -5
    $chart.Axes(2).MaximumScale = 16
    $null = $chart.SeriesCollection(1).ErrorBar(1, 1, -4114, '{1,2,3,4}', '{4,3,2,1}')
    foreach ($kind in 74, 15) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart($kind, 64, 54, 620, 380).Chart
        $series = $chart.SeriesCollection(1)
        $null = $series.ErrorBar(-4168, 1, 1, 2)
        $null = $series.ErrorBar(1, 1, 1, 3)
    }
    foreach ($case in @(
        @(1, -4155, 1, 2), @(76, -4155, 1, 2), @(52, 4, 1, 2),
        @(53, 1, 1, 2), @(53, -4155, 1, 1), @(74, -4155, -4168, 1), @(15, 4, -4168, 1)
    )) {
        $kind, $mode, $direction, $seriesIndex = $case
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart($kind, 64, 54, 620, 380).Chart
        $chart.HasLegend = $false
        if ($direction -eq -4168) {
            while ($chart.SeriesCollection().Count -gt 1) {
                $null = $chart.SeriesCollection(2).Delete()
            }
            $series = $chart.SeriesCollection(1)
            $series.XValues = [double[]]@(5, 9, 15, 23)
            if ($kind -eq 15) {
                $series.BubbleSizes = '{2,4,5,6}'
                $chart.ChartGroups(1).BubbleScale = 35
            }
            $chart.Axes(1).MinimumScale = 0
            $chart.Axes(1).MaximumScale = 35
        } else {
            while ($chart.SeriesCollection().Count -gt 2) {
                $null = $chart.SeriesCollection(3).Delete()
            }
            $chart.SeriesCollection(1).XValues = [string[]]@('A', 'B', 'C', 'D')
            $chart.SeriesCollection(1).Values = [double[]]@(4, 7, 2, 16)
            $chart.SeriesCollection(2).XValues = [string[]]@('A', 'B', 'C', 'D')
            $series = $chart.SeriesCollection($seriesIndex)
        }
        $target = if ($direction -eq -4168) { $series } else { $chart.SeriesCollection(2) }
        $target.Values = [double[]]@(4, 8, 12, 16)
        $yMax = if ($kind -eq 53) { 1 } else { 40 }
        $chart.Axes(2).MinimumScale = 0
        $chart.Axes(2).MaximumScale = $yMax
        $amount = if ($mode -eq 1) { 4 } else { 1 }
        $null = $series.ErrorBar($direction, 1, $mode, $amount)
        $series.ErrorBars.Format.Line.ForeColor.RGB = 65280
        $series.ErrorBars.Format.Line.Weight = 2
        $image = "errors-$($slide.SlideIndex).png"
        $slide.Export((Join-Path $dir $image), 'PNG', 1280, 720)
        $horizontal = $direction -eq -4168
        $visuals += @{
            Slide = $slide.SlideIndex; Image = $image; Horizontal = $horizontal; Series = $seriesIndex - 1
            PixelsPerUnit = if ($horizontal) {
                $chart.PlotArea.InsideWidth * 1280 / $deck.PageSetup.SlideWidth / 35
            } else {
                $chart.PlotArea.InsideHeight * 720 / $deck.PageSetup.SlideHeight / $yMax
            }
        }
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
$visuals | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $dir 'error-visuals.json') -Encoding utf8NoBOM
$hash = (Get-FileHash -LiteralPath $source).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-error-bars
if ($LASTEXITCODE) { throw '误差线验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '原件发生变化' }
$state = $report | ConvertFrom-Json
$zip = [IO.Compression.ZipFile]::OpenRead($state.saved)
try {
    foreach ($case in @(
        @(1, 'percentage', 'plus', '1', '20'), @(2, 'fixedVal', 'minus', '0', '3'),
        @(5, 'stdErr', 'both', '0', $null), @(6, 'stdDev', 'plus', '0', '2')
    )) {
        $entry = $zip.GetEntry("ppt/charts/chart$($case[0]).xml")
        $reader = [IO.StreamReader]::new($entry.Open())
        try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $bar = $xml.SelectSingleNode("//*[local-name()='errBars']")
        $names = 'errValType', 'errBarType', 'noEndCap', 'val'
        for ($i = 0; $i -lt $names.Count; $i++) {
            $child = $bar.SelectSingleNode("*[local-name()='$($names[$i])']")
            $actual = if ($null -ne $child) { $child.GetAttribute('val') }
            if ($actual -ne $case[$i + 1]) {
                throw "误差线属性 $($names[$i]) 写回值不符"
            }
        }
    }
    $reader = [IO.StreamReader]::new($zip.GetEntry('ppt/charts/chart7.xml').Open())
    try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $bar = $xml.SelectSingleNode("//*[local-name()='errBars']")
    $positive = $bar.SelectNodes("*[local-name()='plus']//*[local-name()='v']").InnerText -join ','
    $negative = $bar.SelectNodes("*[local-name()='minus']//*[local-name()='v']").InnerText -join ','
    if ($bar.SelectSingleNode("*[local-name()='errValType']").GetAttribute('val') -ne 'cust' -or
        $positive -ne '1,3,2,4' -or $negative -ne '4,3,2,1') {
        throw '自定义误差值写回不符'
    }
    foreach ($case in @(@(8, 'percentage', 'minus', '1', '25'), @(9, 'fixedVal', 'plus', '0', '4'))) {
        $reader = [IO.StreamReader]::new($zip.GetEntry("ppt/charts/chart$($case[0]).xml").Open())
        try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $axes = $xml.SelectNodes("//*[local-name()='errBars']")
        if ($axes.Count -ne 2 -or $axes[0].FirstChild.val -ne 'x' -or $axes[1].FirstChild.val -ne 'y') {
            throw 'XY 图误差线轴写回不符'
        }
        $names = 'errValType', 'errBarType', 'noEndCap', 'val'
        for ($i = 0; $i -lt $names.Count; $i++) {
            if ($axes[0].SelectSingleNode("*[local-name()='$($names[$i])']").GetAttribute('val') -ne $case[$i + 1]) {
                throw "X 轴误差线属性 $($names[$i]) 写回不符"
            }
        }
        if ($axes[1].SelectSingleNode("*[local-name()='val']").GetAttribute('val') -ne '3') {
            throw '修改 X 轴误差线影响了 Y 轴'
        }
    }
} finally { $zip.Dispose() }
$deck = $app.Presentations.Open($state.saved, -1, 0, 0)
try {
    foreach ($slide in $deck.Slides) {
        if ($slide.SlideIndex -gt 9) { continue }
        if (!$slide.Shapes.Item(1).Chart.SeriesCollection(1).HasErrorBars) {
            throw "PowerPoint 重开第 $($slide.SlideIndex) 页未保留误差线"
        }
    }
} finally { $deck.Close() }
$report
