param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$DesktopExecutable,
    [Parameter(Mandatory)][string]$Identifier,
    [string]$Origin = 'http://localhost:1420'
)

$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app = New-Object -ComObject PowerPoint.Application
$categories = @('North', 'East', 'South', 'West')
$values = @(@(7, 11, 4, -3), @(9, 6, 10, 2))

function Test-LineStroke([string]$File) {
    $package = [IO.Compression.ZipFile]::OpenRead($File)
    try {
        $stream = $package.GetEntry('ppt/charts/chart1.xml').Open()
        $xml = [Xml.XmlDocument]::new()
        try { $xml.Load($stream) } finally { $stream.Dispose() }
        $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
        $ns.AddNamespace('c', 'http://schemas.openxmlformats.org/drawingml/2006/chart')
        $ns.AddNamespace('a', 'http://schemas.openxmlformats.org/drawingml/2006/main')
        $stroke = $xml.SelectSingleNode('//c:line3DChart/c:ser[1]/c:spPr/a:ln', $ns)
        return $stroke.GetAttribute('w') -eq '41275' -and $stroke.SelectSingleNode('a:prstDash/@val', $ns).Value -eq 'dash'
    } finally { $package.Dispose() }
}

foreach ($rightAngles in @($false, $true)) {
    $name = if ($rightAngles) { '直角三维折线' } else { '透视三维折线' }
    $source = Join-Path $directory "$name.pptx"
    $deck = $app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth = 960
        $deck.PageSetup.SlideHeight = 540
        $slide = $deck.Slides.Add(1, 12)
        $chart = $slide.Shapes.AddChart(-4101, 75, 50, 810, 435).Chart
        while ($chart.SeriesCollection().Count -gt 2) { [void]$chart.SeriesCollection(3).Delete() }
        for ($index = 0; $index -lt 2; $index++) {
            $series = $chart.SeriesCollection($index + 1)
            $series.Name = @('Plan', 'Actual')[$index]
            $series.XValues = $categories
            $series.Values = $values[$index]
            $series.Format.Line.ForeColor.RGB = @(0xc47244, 0x317ded)[$index]
        }
        $chart.HasTitle = $true
        $chart.HasLegend = $true
        $chart.ChartTitle.Text = $name
        $chart.Rotation = 28
        $chart.Elevation = 20
        $chart.DepthPercent = 120
        $chart.GapDepth = 110
        $chart.Perspective = 34
        $chart.RightAngleAxes = $rightAngles
        $chart.Axes(2).MinimumScale = -5
        $chart.Axes(2).MaximumScale = 15
        $chart.Axes(2).MajorUnit = 5
        $deck.SaveAs($source, 24)
        $slide.Export((Join-Path $directory "$name.png"), 'PNG', 1280, 720)
    } finally { $deck.Close() }

    $reports = @(node "$PSScriptRoot/verify-native-presentation.cjs" $DesktopExecutable $source $Identifier $Origin --chart-line-3d)
    if ($LASTEXITCODE -ne 0 -or !$reports.Count) { throw "Desktop 三维折线图回归失败：$name" }
    $report = $reports[-1] | ConvertFrom-Json
    if (!(Test-LineStroke $report.saved)) { throw "保存包里的折线带宽度或线型不一致：$name" }
    $saved = $app.Presentations.Open($report.saved, -1, 0, 0)
    try {
        $chart = $saved.Slides.Item(1).Shapes.Item(1).Chart
        if ($chart.ChartType -ne -4101 -or $chart.Rotation -ne 36 -or
            $chart.RightAngleAxes -ne $rightAngles -or !$chart.Axes(3).ReversePlotOrder) {
            throw "PowerPoint 重开后图表视图不一致：$name"
        }
        $seriesFormat = $chart.SeriesCollection(1).Format
        if (!$chart.ChartGroups(1).HasDropLines -or $seriesFormat.Line.ForeColor.RGB -ne 0x90602f -or
            $seriesFormat.Fill.ForeColor.RGB -ne 0x42773a) {
            throw "PowerPoint 重开后图表颜色或垂线不一致：$name"
        }
        for ($index = 0; $index -lt 2; $index++) {
            $series = $chart.SeriesCollection($index + 1)
            if ((@($series.Values) -join ',') -ne ($values[$index] -join ',') -or
                (@($series.XValues) -join ',') -ne ($categories -join ',')) {
                throw "PowerPoint 重开后系列数据不一致：$name"
            }
        }
    } finally { $saved.Close() }
    $report | ConvertTo-Json -Compress
}
