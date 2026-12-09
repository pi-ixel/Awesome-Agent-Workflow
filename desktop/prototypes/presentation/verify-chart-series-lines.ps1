param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir 'series-lines-source.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    foreach ($kind in 52, 58, 53, 59) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $group = $slide.Shapes.AddChart($kind, 64, 54, 620, 380).Chart.ChartGroups(1)
        $group.HasSeriesLines = $true
        $group.SeriesLines.Format.Line.ForeColor.RGB = 255
        $group.SeriesLines.Format.Line.Weight = 2
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }

$hash = (Get-FileHash -LiteralPath $source).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-series-lines
if ($LASTEXITCODE) { throw 'Stacked chart series line regression failed' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'Original file changed' }
$saved = ($report | ConvertFrom-Json).saved
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    foreach ($index in 1..4) {
        $group = $deck.Slides.Item($index).Shapes.Item(1).Chart.ChartGroups(1)
        if ($index -eq 1) {
            if ($group.HasSeriesLines) { throw 'Series lines were not removed' }
        } else {
            if (!$group.HasSeriesLines) { throw "No series lines on slide $index" }
            $line = $group.SeriesLines.Format.Line
            if ($line.ForeColor.RGB -ne 0xAA5500 -or [Math]::Abs($line.Weight - 1.5) -gt 0.01 -or
                $line.DashStyle -eq 1) { throw "Unexpected series line stroke on slide $index" }
        }
    }
} finally { $deck.Close() }
$report
