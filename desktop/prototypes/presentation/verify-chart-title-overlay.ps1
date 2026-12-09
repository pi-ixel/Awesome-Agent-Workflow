param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir 'title-overlay-source.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    foreach ($kind in 51, 65, -4169, 5, 81) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart($kind, 64, 54, 550, 345).Chart
        $chart.HasTitle = $true
        $chart.ChartTitle.Text = 'Delivery status'
        $chart.ChartTitle.IncludeInLayout = $true
        $chart.HasLegend = $false
        $chart.PlotArea.Format.Fill.Solid()
        $chart.PlotArea.Format.Fill.ForeColor.RGB = 0xE2EEFA
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
$original = $app.Presentations.Open($source, -1, 0, 0)
try {
    $geometry = foreach ($slide in $original.Slides) {
        $chart = $slide.Shapes.Item(1).Chart
        @{ Top = $chart.PlotArea.InsideTop; Height = $chart.PlotArea.InsideHeight; TitleTop = $chart.ChartTitle.Top }
    }
} finally { $original.Close() }

$hash = (Get-FileHash -LiteralPath $source).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-title-overlay
if ($LASTEXITCODE) { throw 'Chart title overlay regression failed' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'Original file changed' }
$saved = ($report | ConvertFrom-Json).saved
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    foreach ($index in 1..5) {
        $chart = $deck.Slides.Item($index).Shapes.Item(1).Chart
        $before = $geometry[$index - 1]
        if (!$chart.HasTitle -or $chart.ChartTitle.IncludeInLayout -or $chart.ChartTitle.Text -ne 'Delivery status' -or
            $before.Top - $chart.PlotArea.InsideTop -lt 15 -or $chart.PlotArea.InsideHeight -le $before.Height -or
            [Math]::Abs($chart.ChartTitle.Top - $before.TitleTop) -gt 0.1) {
            throw "PowerPoint did not retain the title overlay and plot geometry on slide $index"
        }
    }
} finally { $deck.Close() }
$report
