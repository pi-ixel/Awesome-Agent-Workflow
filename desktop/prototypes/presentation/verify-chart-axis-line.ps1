param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$Visibility)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir 'axis-line-source.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $kinds = @(51, 57, -4169, 51)
    if ($Visibility) { $kinds += -4169 }
    foreach ($kind in $kinds) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart($kind, 64, 54, 550, 345).Chart
        if ($slide.SlideIndex -eq 4) {
            $series = $chart.SeriesCollection(3)
            $series.ChartType = 65
            $series.AxisGroup = 2
            $chart.HasAxis(2,2) = $true
            $chart.Axes(2,2).Format.Line.ForeColor.RGB = 0x4422CC
            $chart.Axes(2,2).Format.Line.Weight = 3
        }
        $category = $chart.Axes(1,1).Format.Line
        $category.ForeColor.RGB = 0x4422CC
        $category.Weight = 3
        $value = $chart.Axes(2,1).Format.Line
        $value.ForeColor.RGB = 0x4B8016
        $value.Weight = 2
        if ($Visibility) {
            $chart.Axes(2,1).HasMajorGridlines = $true
            $chart.PlotArea.Format.Fill.Visible = -1
            $chart.PlotArea.Format.Fill.Solid()
            $chart.PlotArea.Format.Fill.ForeColor.RGB = 0xF3E3BD
            if ($slide.SlideIndex -eq 5) {
                foreach ($type in 1,2) {
                    $axis = $chart.Axes($type,1)
                    $axis.TickLabelPosition = -4142
                    $axis.MajorTickMark = 2
                    $axis.HasMajorGridlines = $true
                }
            }
        }
    }
    $deck.SaveAs($source,24)
} finally { $deck.Close() }

$hash = (Get-FileHash -LiteralPath $source).Hash
$mode = if ($Visibility) { 'chart-axis-visibility' } else { 'chart-axis-line' }
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
if ($LASTEXITCODE) { throw 'Chart axis line regression failed' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'Original file changed' }
$output = $report | ConvertFrom-Json
$saved = $output.saved
function Get-PlotBounds($chart) {
    $plot = $chart.PlotArea
    $plot.InsideLeft
    $plot.InsideTop
    ($plot.InsideLeft + $plot.InsideWidth)
    ($plot.InsideTop + $plot.InsideHeight)
}
$before = if ($Visibility) {
    $original = $app.Presentations.Open($source, -1, 0, 0)
    try {
        foreach ($i in 1..4) {
            ,@(Get-PlotBounds $original.Slides.Item($i).Shapes.Item(1).Chart)
        }
    } finally { $original.Close() }
}
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    $layoutDeltas = @()
    foreach ($index in 1..4) {
        $chart = $deck.Slides.Item($index).Shapes.Item(1).Chart
        if ($Visibility) {
            $type = if ($index -in 1,4) { 2 } else { 1 }
            $group = if ($index -eq 4) { 2 } else { 1 }
            if ($chart.HasAxis($type,$group)) { throw "Hidden axis still visible on slide $index" }
            $native = @(Get-PlotBounds $chart)
            $edges = switch ($index) { 1 { 0,1 } 2 { 0,3 } 3 { 3 } 4 { 2 } }
            foreach ($axis in $edges) {
                $nativeShift = $native[$axis] - $before[$index-1][$axis]
                $canvasShift = $output.plotMoves[$index-1][$axis]
                $layoutDeltas += [pscustomobject]@{ Slide=$index; Edge=$axis
                    PowerPoint=[Math]::Round($nativeShift,2); AAW=[Math]::Round($canvasShift,2) }
                if ([Math]::Abs($nativeShift - $canvasShift) -gt 8) {
                    throw "Plot edge movement differs from PowerPoint on slide $index, edge $axis. Native $nativeShift, editor $canvasShift"
                }
            }
            continue
        }
        $axis = if ($index -eq 4) { $chart.Axes(2,2) } else { $chart.Axes(1,1) }
        $line = $axis.Format.Line
        if ($line.ForeColor.RGB -ne 0xAA5500 -or [Math]::Abs($line.Weight - 1.5) -gt 0.01 -or
            $line.DashStyle -eq 1 -or $chart.Axes(2,1).Format.Line.ForeColor.RGB -ne 0x4B8016) {
            throw "Wrong persisted axis stroke on slide $index"
        }
    }
    if ($Visibility) {
        $chart = $deck.Slides.Item(5).Shapes.Item(1).Chart
        foreach ($type in 1,2) {
            $axis = $chart.Axes($type,1)
            if (!$chart.HasAxis($type,1) -or $axis.TickLabelPosition -ne -4142 -or !$axis.HasMajorGridlines) {
                throw 'PowerPoint did not preserve the scatter axes with only labels hidden'
            }
        }
    }
} finally { $deck.Close() }
$output | Add-Member -NotePropertyName nativePlotMoves -NotePropertyValue $layoutDeltas
$output | ConvertTo-Json -Depth 5 -Compress
