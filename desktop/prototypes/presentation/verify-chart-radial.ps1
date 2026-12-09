param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [ValidateSet('pie','doughnut')][string]$Type = 'pie',
    [switch]$Details,
    [switch]$Automatic,
    [string]$DefaultLegendFixture,
    [switch]$SwitchType,
    [switch]$ThreeDimensional
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '扇区图.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
if ($ThreeDimensional) {
    Add-Type -AssemblyName System.Drawing
    function Get-ColorBounds([string]$Image) {
        $bitmap = [Drawing.Bitmap]::new($Image)
        try {
            $left = $bitmap.Width; $right = 0; $top = $bitmap.Height; $bottom = 0
            for ($y = 0; $y -lt $bitmap.Height; $y++) {
                for ($x = 0; $x -lt $bitmap.Width; $x++) {
                    $pixel = $bitmap.GetPixel($x, $y)
                    $max = [Math]::Max([Math]::Max([int]$pixel.R, [int]$pixel.G), [int]$pixel.B)
                    $min = [Math]::Min([Math]::Min([int]$pixel.R, [int]$pixel.G), [int]$pixel.B)
                    if ($max - $min -le 30) { continue }
                    $left = [Math]::Min($left, $x); $right = [Math]::Max($right, $x)
                    $top = [Math]::Min($top, $y); $bottom = [Math]::Max($bottom, $y)
                }
            }
            return @(($right - $left + 1), ($bottom - $top + 1))
        } finally { $bitmap.Dispose() }
    }
    $images = @(Join-Path $dir '立体饼图导入.png'; Join-Path $dir '立体饼图编辑.png')
    $saved = $null
    try {
        $deck = $app.Presentations.Add(-1)
        try {
            $deck.PageSetup.SlideWidth = 960
            $deck.PageSetup.SlideHeight = 540
            $slide = $deck.Slides.Add(1, 12)
            $chart = $slide.Shapes.AddChart2(-1, -4102, 30, 25, 520, 320).Chart
            $chart.HasTitle = $false
            $chart.HasLegend = $false
            $chart.Elevation = 25
            $chart.Rotation = 45
            $chart.DepthPercent = 100
            $values = $chart.SeriesCollection(1).Values -join ','
            $deck.SaveAs($source, 24)
            $slide.Export($images[0], 'PNG', 1280, 720)
        } finally { $deck.Close() }
        $hash = (Get-FileHash -LiteralPath $source).Hash
        $editor = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-pie3d'
        if ($LASTEXITCODE) { throw '三维饼图交互验收失败' }
        $report = $editor | ConvertFrom-Json
        $saved = $report.saved
        if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '修改了三维饼图原件' }
        $reopened = $app.Presentations.Open($saved, -1, 0, 0)
        try {
            $slide = $reopened.Slides.Item(1)
            $chart = ($slide.Shapes | Where-Object HasChart -EQ -1).Chart
            if ($chart.ChartType -ne -4102 -or $chart.Elevation -ne 65 -or $chart.Rotation -ne 130 -or
                $chart.DepthPercent -ne 135 -or ($chart.SeriesCollection(1).Values -join ',') -ne $values) {
                throw 'PowerPoint 重开未保留三维饼图视图及数据'
            }
            $series = $chart.SeriesCollection(1)
            if ($series.Points(1).Format.Line.ForeColor.RGB -ne 0xAA6622 -or
                [Math]::Abs($series.Points(1).Format.Line.Weight - 2.5) -gt 0.01 -or
                $series.Points(2).Format.Line.Visible -ne 0) {
                throw 'PowerPoint 重开未保留扇区描边与隐藏状态'
            }
            $slide.Export($images[1], 'PNG', 1280, 720)
        } finally { $reopened.Close() }
        $maximum = 0.0
        for ($i = 0; $i -lt 2; $i++) {
            $native = Get-ColorBounds $images[$i]
            $preview = if ($i -eq 0) { $report.initialBounds } else { $report.revisedBounds }
            $maximum = [Math]::Max($maximum, [Math]::Max(
                [Math]::Abs($native[0] - $preview[2]), [Math]::Abs($native[1] - $preview[3])))
        }
        if ($maximum -gt 8) { throw "三维轮廓的宽高偏差过大（$maximum px）" }
        @{Reopened=$true; MaxSilhouetteSizeErrorPx=[Math]::Round($maximum, 2)} | ConvertTo-Json -Compress
    } finally {
        foreach ($file in @($source, $saved) + $images) {
            if ($file -and (Test-Path -LiteralPath $file -PathType Leaf)) { Remove-Item -LiteralPath $file }
        }
    }
    return
}
if ($DefaultLegendFixture) {
    Add-Type -AssemblyName System.Drawing
    $fixture = (Resolve-Path -LiteralPath $DefaultLegendFixture).Path
    $before = (Get-FileHash -LiteralPath $fixture).Hash
    foreach ($dimensions in @(@(810,405),@(440,260),@(220,160))) {
        $sample = Join-Path $dir "默认图例-$($dimensions[0]).pptx"
        $reference = Join-Path $dir "PowerPoint-$($dimensions[0]).png"
        $deck = $app.Presentations.Open($fixture, -1, 0, 0)
        try {
            $slide = $deck.Slides.Item(1)
            $shape = $slide.Shapes.Item(1)
            $shape.Width = $dimensions[0]
            $shape.Height = $dimensions[1]
            $chart = $shape.Chart
            $font = $chart.Legend.Font.Size
            $rows = if ($chart.Legend.Height -gt 2.5 * $font) { 2 } else { 1 }
            $scale = 1280 / $deck.PageSetup.SlideWidth
            $origin = @(($shape.Left * $scale), ($shape.Top * $scale))
            $edgeX = [Math]::Ceiling(($shape.Left + $shape.Width) * $scale)
            $edgeY = [Math]::Ceiling(($shape.Top + $chart.Legend.Top) * $scale)
            $slide.Export($reference,'PNG',1280,720)
            $deck.SaveCopyAs($sample, 24)
        } finally {
            $deck.Saved = -1
            $deck.Close()
        }
        $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'chart-radial-layout'
        if ($LASTEXITCODE) { throw '默认图例验收失败' }
        $measured = ($result | ConvertFrom-Json).charts[0]
        if ([Math]::Abs($measured.legendFontPt - $font) -gt 0.01 -or $measured.legendRows -ne $rows) {
            throw "图例字体或换行不同，尺寸 $($dimensions -join '×')"
        }
        $bitmap = [Drawing.Bitmap]::new($reference)
        try {
            $left = $edgeX; $right = 0; $top = $edgeY; $bottom = 0
            for ($y = [Math]::Floor($origin[1]); $y -lt $edgeY; $y++) {
                for ($x = [Math]::Floor($origin[0]); $x -lt $edgeX; $x++) {
                    $pixel = $bitmap.GetPixel($x, $y)
                    if ([Math]::Min($pixel.R, [Math]::Min($pixel.G, $pixel.B)) -ge 224) { continue }
                    $left = [Math]::Min($left, $x); $right = [Math]::Max($right, $x)
                    $top = [Math]::Min($top, $y); $bottom = [Math]::Max($bottom, $y)
                }
            }
            $bounds = @((($left - $origin[0]) / $scale), (($top - $origin[1]) / $scale),
                (($right - $left + 1) / $scale), (($bottom - $top + 1) / $scale))
        } finally { $bitmap.Dispose() }
        $errors = for ($index = 0; $index -lt 4; $index++) {
            [Math]::Abs($measured.plot[$index] * 0.75 - $bounds[$index])
        }
        $maximum = ($errors | Measure-Object -Maximum).Maximum
        if ($maximum -ge 1) { throw "绘图区偏差 $maximum pt，尺寸 $($dimensions -join '×')" }
        @{ width = $dimensions[0]; height = $dimensions[1]; fontPt = $font
            rows = $rows; maximumPlotErrorPt = $maximum } | ConvertTo-Json -Compress
    }
    if ((Get-FileHash -LiteralPath $fixture).Hash -ne $before) { throw 'PowerPoint 样本原件被修改' }
    return
}
if ($Automatic) {
    $source = Join-Path $dir '饼图布局验收.pptx'
    $cases = @(
        @(5,220,220,-4152,1), @(-4120,220,220,-4152,1),
        @(5,350,260,-4152,0), @(-4120,350,260,-4152,0),
        @(5,220,220,-4107,1), @(-4120,350,260,-4107,1),
        @(5,300,220,0,1), @(-4120,300,220,0,0),
        @(5,220,220,-4160,1), @(-4120,350,260,-4160,0),
        @(5,220,220,-4131,1), @(-4120,350,260,-4131,0)
    )
    $native = @()
    $sample = $null
    try {
        $deck = $app.Presentations.Add(-1)
        try {
            $slide = $deck.Slides.Add(1,12)
            foreach ($case in $cases) {
                $chart = $slide.Shapes.AddChart($case[0],20,20,$case[1],$case[2]).Chart
                $chart.HasTitle = $case[4] -eq 1
                $chart.HasLegend = $case[3] -ne 0
                if ($chart.HasTitle) { $chart.ChartTitle.Text = '销售额' }
                if ($chart.HasLegend) { $chart.Legend.Position = $case[3] }
                $plot = $chart.PlotArea
                $native += @{Bounds=@($plot.InsideLeft,$plot.InsideTop,$plot.InsideWidth,$plot.InsideHeight)}
            }
            $deck.SaveAs($source,24)
        } finally { $deck.Close() }
        $hash = (Get-FileHash -LiteralPath $source).Hash
        $output = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-radial-layout'
        if ($LASTEXITCODE) { throw '扇区图自动布局验收失败' }
        $report = $output | ConvertFrom-Json
        $sample = $report.sample
        if ($report.charts.Count -ne $cases.Count) { throw '图表数不符' }
        $maxError = 0.0
        for ($i = 0; $i -lt $cases.Count; $i++) {
            $plotError = 0.0
            for ($j = 0; $j -lt 4; $j++) {
                $plotError = [math]::Max($plotError, [math]::Abs($report.charts[$i].plot[$j] * 0.75 - $native[$i].Bounds[$j]))
            }
            if ($plotError -ge 1) {
                $actual = ($report.charts[$i].plot | ForEach-Object { [Math]::Round($_ * 0.75, 3) }) -join ', '
                $expected = ($native[$i].Bounds | ForEach-Object { [Math]::Round($_, 3) }) -join ', '
                throw "第 $($i + 1) 张图的圆盘偏差为 $([Math]::Round($plotError, 3)) pt。Desktop [$actual]，PowerPoint [$expected]"
            }
            $maxError = [math]::Max($maxError, $plotError)
        }
        foreach ($i in 4,5,8,9) {
            if ($report.charts[$i].legendRows -ne 2) { throw "第 $($i + 1) 张图的图例行数不符" }
        }
        if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'PowerPoint 样本原件被修改' }
        [pscustomobject]@{Charts=$cases.Count; MaxErrorPt=[math]::Round($maxError,2); HorizontalLegendRows=@(2,2,2,2)} | ConvertTo-Json -Compress
    } finally {
        if ($sample) { Remove-Item -LiteralPath $sample }
        if (Test-Path -LiteralPath $source -PathType Leaf) { Remove-Item -LiteralPath $source }
    }
    return
}
$deck = $app.Presentations.Add(-1)
$doughnut = $Type -eq 'doughnut'
$nativeType = if ($doughnut) { -4120 } else { 5 }
try {
    $slide = $deck.Slides.Add(1,12)
    $chart = $slide.Shapes.AddChart($nativeType,64,54,620,380).Chart
    $series = $chart.SeriesCollection()
    $targetCount = if ($doughnut -and !$SwitchType) { 2 } else { 1 }
    while ($series.Count -gt $targetCount) { $series.Item($series.Count).Delete() }
    while ($series.Count -lt $targetCount) { $series.NewSeries() | Out-Null }
    for ($index=1; $index -le $targetCount; $index++) {
        $item = $series.Item($index)
        $item.Name = "系列 $index"
        $item.XValues = @('调研','开发','验收')
        $item.Values = @((2 * $index), (3 * $index), (5 * $index))
    }
    $chart.HasLegend = $true
    if ($SwitchType) {
        $chart.ChartGroups(1).FirstSliceAngle = 75
        $point = $series.Item(1).Points(2)
        $point.Format.Fill.ForeColor.RGB = 0x546C12
        $series.Item(1).ApplyDataLabels()
        $series.Item(1).DataLabels().ShowValue = $false
        $series.Item(1).DataLabels().ShowPercentage = $true
    }
    if ($Details) {
        $first = $series.Item(1)
        $initialRing = if ($doughnut) { $series.Item(2) } else { $first }
        $initialRing.Explosion = 15
        $first.Points(2).Explosion = 22
        $first.ApplyDataLabels()
        $first.DataLabels().ShowValue = $false
        $first.DataLabels().ShowPercentage = $true
        $first.HasLeaderLines = $true
        $first.Points(1).DataLabel.Left += 60
        $first.Points(1).DataLabel.Top += 24
    }
    $deck.SaveAs($source,24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $source).Hash
$mode = if ($SwitchType) { 'chart-radial-switch' } elseif ($Details) { 'chart-radial-details' } else { 'chart-radial' }
$output = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
if ($LASTEXITCODE) { throw '扇区图画布验收失败' }
$report = $output | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'PowerPoint 样本原件被修改' }

if ($SwitchType) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    function Get-WorkbookHash([string]$File) {
        $zip = [IO.Compression.ZipFile]::OpenRead($File)
        try {
            $entry = @($zip.Entries | Where-Object FullName -like 'ppt/embeddings/*.xlsx')
            if ($entry.Count -ne 1) { throw '样本应包含一个内嵌工作簿' }
            $stream = $entry[0].Open()
            try { (Get-FileHash -InputStream $stream).Hash } finally { $stream.Dispose() }
        } finally { $zip.Dispose() }
    }
    if ((Get-WorkbookHash $source) -ne (Get-WorkbookHash $report.saved)) {
        throw '切换图表类型修改了内嵌工作簿'
    }
}
$image = Join-Path (Split-Path -Parent $report.saved) 'PowerPoint 扇区图.png'
$deck = $app.Presentations.Open($report.saved,-1,0,0)
try {
    $slide = $deck.Slides.Item(1)
    $chart = $slide.Shapes.Item(1).Chart
    if ($SwitchType) {
        $expectedType = if ($doughnut) { 5 } else { -4120 }
        $group = $chart.ChartGroups(1)
        $first = $chart.SeriesCollection(1)
        if ([int]$chart.ChartType -ne $expectedType -or $chart.SeriesCollection().Count -ne 1 -or
            $group.FirstSliceAngle -ne 75 -or (!$doughnut -and $group.DoughnutHoleSize -ne 64) -or
            ($first.Values -join ',') -cne '2,3,5' -or
            $first.Points(2).Format.Fill.ForeColor.RGB -ne 0x546C12 -or
            $first.Points(1).DataLabel.Text -cne '20%') {
            throw '转换后重开的类型、数据、起始角度、扇区颜色或标签不符'
        }
        [pscustomobject]@{SourceType=$Type; SavedType=$expectedType; Series=1; Saved=$report.saved} | ConvertTo-Json -Compress
        return
    }
    $slide.Export($image,'PNG',960,540)
    $ring = if ($doughnut) { 2 } else { 1 }
    $group = $chart.ChartGroups(1)
    $expectedType = if (!$Details) { $nativeType } elseif ($doughnut) { 80 } else { 69 }
    if ([int]$chart.ChartType -ne $expectedType -or $chart.SeriesCollection().Count -ne $ring -or
        $group.FirstSliceAngle -ne 120 -or ($doughnut -and $group.DoughnutHoleSize -ne 65) -or
        ($chart.SeriesCollection(1).Values -join ',') -cne '2,3,5' -or
        $chart.SeriesCollection($ring).Points(2).Format.Fill.ForeColor.RGB -ne 0x546C12 -or
        $chart.SeriesCollection(1).Points(1).Format.Fill.ForeColor.RGB -ne 0x865523 -or
        $chart.SeriesCollection(1).Points(1).DataLabel.Text -cne '20%') {
        throw '重开后的类型、扇区样式、数据或百分比标签不正确'
    }
    if ($Details) {
        $first = $chart.SeriesCollection(1)
        $editedRing = $chart.SeriesCollection($ring)
        $expectedFirst = if ($doughnut) { 0 } else { 28 }
        $expectedPoint = if ($doughnut) { 22 } else { 0 }
        if (!$first.HasLeaderLines -or $first.Explosion -ne $expectedFirst -or
            $first.Points(2).Explosion -ne $expectedPoint -or
            $editedRing.Explosion -ne 28 -or $editedRing.Points(2).Explosion -ne 0) {
            throw "重开后扇区分离或标签引线不符：引线 $($first.HasLeaderLines)，第一环 $($first.Explosion)/$($first.Points(2).Explosion)，编辑环 $($editedRing.Explosion)/$($editedRing.Points(2).Explosion)"
        }
    }
    $added = $deck.Slides.Item(2).Shapes.Item(1).Chart
    if ($doughnut) { $addedType = 5; $rings = 1 } else { $addedType = -4120; $rings = 2 }
    if ([int]$added.ChartType -ne $addedType -or $added.SeriesCollection().Count -ne $rings -or
        ($added.SeriesCollection(1).Values -join ',') -cne '4,6,5') {
        throw '新建图表未保存为可编辑的原生图表'
    }
} finally { $deck.Close() }
[pscustomobject]@{Type=$Type; Saved=$report.saved; Canvas=$report.canvas; PowerPoint=$image} | ConvertTo-Json -Compress
