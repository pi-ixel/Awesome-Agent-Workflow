param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir 'reference-lines-source.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'

function Measure-RedLine([string]$Path) {
    $image = [Drawing.Bitmap]::new($Path)
    try {
        $columns = [int[]]::new($image.Width)
        $rows = [int[]]::new($image.Height)
        for ($y = 0; $y -lt $image.Height; $y++) {
            for ($x = 0; $x -lt $image.Width; $x++) {
                $color = $image.GetPixel($x, $y)
                if ($color.R -gt 205 -and $color.G -lt 70 -and $color.B -lt 70) {
                    $columns[$x]++
                    $rows[$y]++
                }
            }
        }
        $horizontal = ($rows | Measure-Object -Maximum).Maximum
        $vertical = ($columns | Measure-Object -Maximum).Maximum
        $lineY = [Array]::IndexOf($rows, [int]$horizontal)
        $start = $end = -1
        for ($x = 0; $x -lt $image.Width; $x++) {
            $color = $image.GetPixel($x, $lineY)
            if ($color.R -gt 205 -and $color.G -lt 70 -and $color.B -lt 70) {
                if ($start -lt 0) { $start = $x }
                $end = $x
            }
        }
        @{ Horizontal = $horizontal; Vertical = $vertical; X = [Array]::IndexOf($columns, [int]$vertical);
           Start = $start; End = $end }
    } finally { $image.Dispose() }
}

$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    foreach ($kind in 51, 57, 65, 1, -4169) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart($kind, 64, 54, 620, 380).Chart
        $chart.HasLegend = $true
        $chart.Legend.Position = if ($slide.SlideIndex -eq 3) { -4152 } else { -4107 }
        if ($kind -eq -4169) {
            $chart.Axes(1).MinimumScale = 0
            $chart.Axes(1).MaximumScale = 12
        }
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }

$hash = (Get-FileHash -LiteralPath $source).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-reference-lines
if ($LASTEXITCODE) { throw 'Chart reference line interaction check failed' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'Original file changed' }
$saved = ($report | ConvertFrom-Json).saved
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    $original = $app.Presentations.Open($source, -1, 0, 0)
    foreach ($index in 1..5) {
        $shape = $deck.Slides.Item($index).Shapes.Item(1)
        $chart = $shape.Chart
        $expectedCount = $original.Slides.Item($index).Shapes.Item(1).Chart.SeriesCollection().Count + 1
        if ($chart.SeriesCollection().Count -ne $expectedCount) { throw "Unexpected series count on slide $index" }
        $target = $chart.SeriesCollection($expectedCount)
        $name = if ($index -eq 4) { 'Final target' } else { 'Target' }
        if (!$chart.HasLegend -or $chart.Legend.LegendEntries().Count -ne $expectedCount) {
            throw "PowerPoint did not include the reference in the legend on slide $index"
        }
        if ($target.Name -ne $name -or $target.Format.Line.ForeColor.RGB -ne 255 -or
            [Math]::Abs($target.Format.Line.Weight - 2) -gt 0.01) {
            throw "Reference line round trip failed on slide $index"
        }
        if ($index -in 1,3,4) {
            $image = Join-Path $dir "category-reference-$index-powerpoint.png"
            $deck.Slides.Item($index).Export($image, 'PNG', 960, 540)
            $line = Measure-RedLine $image
            $axis = $chart.Axes(1,1)
            $plot = $chart.PlotArea
            $pixelScale = 960 / $deck.PageSetup.SlideWidth
            $plotLeft = ($shape.Left + $plot.InsideLeft) * $pixelScale
            $plotWidth = $plot.InsideWidth * $pixelScale
            $inset = if ($axis.AxisBetweenCategories) { $plotWidth / (2 * @($target.Values).Count) } else { 0 }
            $expectedStart = $plotLeft + $inset
            $expectedEnd = $plotLeft + $plotWidth - $inset
            if ($line.Horizontal -lt 100 -or $line.Horizontal -le 4 * $line.Vertical -or
                [Math]::Abs($line.Start - $expectedStart) -gt 9 -or [Math]::Abs($line.End - $expectedEnd) -gt 9) {
                throw "PowerPoint reference line endpoints did not match the first and last categories on slide $index"
            }
        }
        if ($index -eq 2) {
            if ((@($target.XValues) -join ',') -ne '2,2' -or (@($target.Values) -join ',') -ne '0,1' -or
                !$chart.Axes(2,1).ReversePlotOrder) {
                throw 'Vertical reference line did not follow the reversed primary axis'
            }
            $image = Join-Path $dir 'bar-reversed-powerpoint.png'
            $deck.Slides.Item($index).Export($image, 'PNG', 960, 540)
            $line = Measure-RedLine $image
            $axis = $chart.Axes(2,1)
            $plot = $chart.PlotArea
            $x = ($shape.Left + $plot.InsideLeft + $plot.InsideWidth *
                ($axis.MaximumScale - 2) / ($axis.MaximumScale - $axis.MinimumScale)) *
                960 / $deck.PageSetup.SlideWidth
            if ($line.Vertical -lt 100 -or $line.Vertical -le 4 * $line.Horizontal -or [Math]::Abs($line.X - $x) -gt 6) {
                throw 'PowerPoint did not draw the vertical reference at the expected X coordinate'
            }
        } elseif (@($target.Values | Where-Object { $_ -ne 3 }).Count -gt 0) {
            throw "Unexpected reference value on slide $index"
        }
        if ($index -eq 5) {
            $endpoints = @($target.XValues)
            if ($endpoints.Count -ne 2 -or $endpoints[0] -ne 0 -or $endpoints[1] -ne 20 -or
                $chart.Axes(1).MaximumScale -ne 20) {
                throw 'Scatter reference line endpoints did not follow the new X axis range'
            }
            $image = Join-Path $dir 'scatter-powerpoint.png'
            $deck.Slides.Item($index).Export($image, 'PNG', 960, 540)
            $line = Measure-RedLine $image
            if ($line.Horizontal -lt 150 -or $line.Horizontal -le 4 * $line.Vertical) {
                throw 'PowerPoint did not draw a horizontal scatter reference'
            }
        }
    }
} finally {
    if ($original) { $original.Close() }
    $deck.Close()
}
$report
