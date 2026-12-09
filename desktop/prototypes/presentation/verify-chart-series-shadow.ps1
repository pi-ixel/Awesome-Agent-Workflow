param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$NativeFixtures,
    [Alias('Family')]
    [ValidateSet('column','line','area','scatter','bubble','pie','doughnut','radar','radarMarker','radarFilled')]
    [string[]]$ChartTypes
)

$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$families = [ordered]@{ column = 51; line = 65; area = 1; scatter = 74; bubble = 15
    pie = 5; doughnut = -4120; radar = -4151; radarMarker = 81; radarFilled = 82 }
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$browser = Join-Path $PSScriptRoot 'verify-ui.cjs'
$app = New-Object -ComObject PowerPoint.Application
try {
    foreach ($family in $(if ($ChartTypes) { $ChartTypes } else { $families.Keys })) {
        $source = Join-Path $directory "$family.pptx"
        $reference = Join-Path $directory "$family.png"
        if ($NativeFixtures) {
            Copy-Item -LiteralPath (Join-Path $NativeFixtures "$family.pptx") -Destination $source
            $original = $app.Presentations.Open($source, -1, 0, 0)
            try { $original.Slides.Item(1).Export($reference, 'PNG', 1280, 720) }
            finally { $original.Close() }
        } else {
            $deck = $app.Presentations.Add(0)
            try {
                $slide = $deck.Slides.Add(1, 12)
                $chart = $slide.Shapes.AddChart2(-1, $families[$family], 75, 55, 810, 405).Chart
                $shadow = $chart.SeriesCollection(1).Format.Shadow
                $shadow.Visible = -1
                $shadow.ForeColor.RGB = 0x5231B9
                $shadow.Blur = 3
                $shadow.OffsetX = 14
                $shadow.OffsetY = 9
                $shadow.Transparency = 0.22
                $slide.Export($reference, 'PNG', 1280, 720)
                $deck.SaveAs($source, 24)
            } finally {
                $deck.Close()
            }
        }

        $report = node $browser $source $directory $edge chart-series-shadow
        if ($LASTEXITCODE) { throw "$family 系列阴影交互验收失败" }
        $report = $report | ConvertFrom-Json
        $reopened = $app.Presentations.Open($report.saved, -1, 0, 0)
        try {
            $chart = $reopened.Slides.Item(1).Shapes.Item(1).Chart
            if ($chart.ChartType -ne $families[$family]) {
                throw "$family 图表类型由 $($families[$family]) 变为 $($chart.ChartType)"
            }
            $shadow = $chart.SeriesCollection(1).Format.Shadow
            if ($shadow.Visible -ne -1 -or $shadow.ForeColor.RGB -ne 0xB4653A -or
                [Math]::Abs($shadow.OffsetX - 11) -gt 0.01 -or [Math]::Abs($shadow.OffsetY) -gt 0.01) {
                throw "$family 系列 1 原生阴影读回不匹配"
            }
            if ($chart.SeriesCollection().Count -gt 1) {
                $shadow = $chart.SeriesCollection(2).Format.Shadow
                if ($shadow.Visible -ne -1 -or $shadow.ForeColor.RGB -ne 0x324A26 -or
                    [Math]::Abs($shadow.OffsetY - 6) -gt 0.01) {
                    throw "$family 系列 2 原生阴影读回不匹配"
                }
            }
            @{ kind = $family; reopened = $true; saved = $report.saved } | ConvertTo-Json -Compress
        } finally {
            $reopened.Close()
        }
    }
} finally {
    [void][Runtime.InteropServices.Marshal]::ReleaseComObject($app)
}
