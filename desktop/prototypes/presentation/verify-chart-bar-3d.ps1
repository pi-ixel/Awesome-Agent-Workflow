param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [switch]$ShapeFixtures
)

$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$fixture = Join-Path $directory '三维柱条图.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$powerPoint = New-Object -ComObject PowerPoint.Application
$deck = $powerPoint.Presentations.Add(-1)
$cases = @(
    @{ Type = 54; Rotation = 28; Elevation = 20; RightAngleAxes = $false; File = 'column-3d.png' },
    @{ Type = 60; Rotation = 32; Elevation = 16; RightAngleAxes = $true; File = 'bar-3d.png' }
)
$categories = @('North', 'East', 'South', 'West')
$plan = @(7, 11, 4, -3)
$actual = @(9, 6, 10, 2)
if ($ShapeFixtures) {
    $shapeNames = @{ 0 = 'box'; 3 = 'cylinder'; 4 = 'cone'; 5 = 'coneToMax'; 1 = 'pyramid'; 2 = 'pyramidToMax' }
    $cases = foreach ($base in $cases) {
        foreach ($preset in @(0, 3, 4, 5, 1, 2)) {
            $direction = if ($base.Type -eq 54) { 'column' } else { 'bar' }
            $base + @{ Preset = $preset; Image = "$($base.Type)-$preset.png"; Title = "$direction-$($shapeNames[$preset])" }
        }
    }
}
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    foreach ($case in $cases) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart($case.Type, 75, 50, 810, 435).Chart
        $image = $case.File
        if ($ShapeFixtures) {
            while ($chart.SeriesCollection().Count -gt 2) { [void]$chart.SeriesCollection(3).Delete() }
            foreach ($index in 0..1) {
                $series = $chart.SeriesCollection($index + 1)
                $series.Name = @('Plan', 'Actual')[$index]
                $series.XValues = $categories
                $series.Values = @($plan, $actual)[$index]
                $series.Format.Fill.Solid()
                $series.Format.Fill.ForeColor.RGB = @(0xCB7829, 0x349AE6)[$index]
            }
            $chart.BarShape = $case.Preset
            $chart.HasTitle = $true
            $chart.ChartTitle.Text = $case.Title
            $chart.Axes(2).MinimumScale = -5
            $chart.Axes(2).MaximumScale = 15
            $chart.Axes(2).MajorUnit = 5
            $image = $case.Image
        } else {
            $chart.ChartData.Activate()
            $workbook = $chart.ChartData.Workbook
            try {
                $sheet = $workbook.Worksheets.Item(1)
                $sheet.Range('A1:D10').ClearContents()
                $sheet.Range('B1').Value2 = 'Plan'
                $sheet.Range('C1').Value2 = 'Actual'
                for ($index = 0; $index -lt $categories.Length; $index++) {
                    $row = $index + 2
                    $sheet.Range("A$row").Value2 = $categories[$index]
                    $sheet.Range("B$row").Value2 = [double]$plan[$index]
                    $sheet.Range("C$row").Value2 = [double]$actual[$index]
                }
                $chart.SetSourceData(("='{0}'" -f $sheet.Name) + '!$A$1:$C$5')
            } finally { $workbook.Close($true) }
        }
        $chart.Rotation = $case.Rotation
        $chart.Elevation = $case.Elevation
        $chart.RightAngleAxes = $case.RightAngleAxes
        $slide.Export((Join-Path $directory $image), 'PNG', 1280, 720)
    }
    $deck.SaveAs($fixture, 24)
} finally { $deck.Close() }

$verification = @(if ($ShapeFixtures) { 'chart-bar-3d-shapes', 'pixels' } else { 'chart-bar-3d' })
$report = node "$PSScriptRoot/verify-ui.cjs" $fixture $directory $edge @verification | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$report.saved) { throw '三维柱条图浏览器回归失败' }
if ($ShapeFixtures -and $report.visuals.Count -ne 2) { throw '缺少三维矩形柱条的 PowerPoint 像素对比结果' }
$saved = $powerPoint.Presentations.Open($report.saved, -1, 0, 0)
try {
    for ($index = 0; $index -lt $cases.Count; $index++) {
        $chart = $saved.Slides.Item($index + 1).Shapes.Item(1).Chart
        if ($ShapeFixtures) {
            $expected = if ($index -eq 3) { 3 } else { $cases[$index].Preset }
            if ($chart.BarShape -ne $expected -or $chart.SeriesCollection(1).BarShape -ne $expected -or $chart.SeriesCollection(2).BarShape -ne $expected) {
                throw "PowerPoint 重开后柱条形状不一致：第 $($index + 1) 页"
            }
        } elseif ($chart.ChartType -ne $cases[$index].Type -or $chart.Rotation -ne 38 -or $chart.RightAngleAxes) {
            throw "PowerPoint 重开后图表类型或镜头参数不一致：第 $($index + 1) 页"
        }
        if ($chart.SeriesCollection().Count -ne 2 -or (@($chart.SeriesCollection(1).Values) -join ',') -ne ($plan -join ',') -or
            (@($chart.SeriesCollection(2).Values) -join ',') -ne ($actual -join ',')) {
            throw "PowerPoint 重开后图表数据不一致：第 $($index + 1) 页"
        }
    }
} finally { $saved.Close() }
$report | ConvertTo-Json -Depth 4 -Compress
