param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir 'color-rule-source.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    foreach ($kind in 51, 57, 5, -4120, 15, 65, -4169, 81) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart($kind, 64, 54, 620, 380).Chart
        if ($kind -in 5, -4120) { $chart.SeriesCollection(1).Points(1).Explosion = 18 }
        if ($kind -in 65, -4169, 81) {
            foreach ($series in 1..$chart.SeriesCollection().Count) {
                $chart.SeriesCollection($series).MarkerStyle = 1
                $chart.SeriesCollection($series).MarkerSize = 8
            }
            $point = $chart.SeriesCollection(1).Points(1)
            $point.MarkerStyle = 8
            $point.MarkerSize = 11
            $point.MarkerForegroundColor = 0x884422
        }
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $source).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-color-rule
if ($LASTEXITCODE) { throw 'Conditional point color regression failed' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'Original file changed' }
$saved = ($report | ConvertFrom-Json).saved
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    foreach ($index in 1..8) {
        $chart = $deck.Slides.Item($index).Shapes.Item(1).Chart
        foreach ($s in 1..$chart.SeriesCollection().Count) {
            $series = $chart.SeriesCollection($s)
            $values = @($series.Values)
            for ($point = 0; $point -lt $values.Count; $point++) {
                $expected = if ($values[$point] -lt 2.5) { 0x3D17CA } elseif ($values[$point] -lt 4.3) { 0x0075CF } else { 0x4B8016 }
                $nativePoint = $series.Points($point + 1)
                $color = if ($index -ge 6) { $nativePoint.MarkerBackgroundColor } else { $nativePoint.Format.Fill.ForeColor.RGB }
                if ($color -ne $expected) {
                    throw "Wrong point color on slide $index, series $s, index $point"
                }
                if ($index -ge 6 -and $s -eq 1 -and $point -eq 0 -and
                    ($nativePoint.MarkerStyle -ne 8 -or $nativePoint.MarkerSize -ne 11 -or
                    $nativePoint.MarkerForegroundColor -ne 0x884422)) {
                    throw "Marker shape, size or outline changed on slide $index"
                }
            }
        }
        if ($index -in 3, 4 -and $chart.SeriesCollection(1).Points(1).Explosion -ne 18) { throw 'Slice explosion changed' }
    }
} finally { $deck.Close() }
$report
