param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $directory '新建图形占位符.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $directory $edge 'graphic-template-slots'
if ($LASTEXITCODE) { throw '图形占位符编辑用例失败' }
$report = $result | ConvertFrom-Json

function Assert-ValueTicks($axis, $ticks, $scenario) {
    $count = [int][Math]::Round(($axis.MaximumScale - $axis.MinimumScale) / $axis.MajorUnit)
    $expected = @(0..$count | ForEach-Object { $axis.MinimumScale + $_ * $axis.MajorUnit })
    if (Compare-Object -ReferenceObject $expected -DifferenceObject $ticks -SyncWindow 0) {
        throw "槽位图表刻度不一致（$scenario）。PowerPoint：$expected，AAW：$ticks"
    }
}

function Assert-Stroke($line, $observed, $label) {
    $rgb = $line.ForeColor.RGB
    $color = '#{0:X2}{1:X2}{2:X2}' -f ($rgb -band 255), (($rgb -shr 8) -band 255), (($rgb -shr 16) -band 255)
    if ($observed.color -ne $color -or [Math]::Abs($observed.widthPt - $line.Weight) -gt 0.01) {
        throw "线条样式不一致（$label）。PowerPoint：$color $($line.Weight) pt，AAW：$($observed.color) $($observed.widthPt) pt"
    }
}

function Compare-Plot($chart, $bounds, $scenario) {
    $plot = $chart.PlotArea
    $expected = @($plot.InsideLeft, $plot.InsideTop, ($plot.InsideLeft + $plot.InsideWidth), ($plot.InsideTop + $plot.InsideHeight))
    $actual = @($bounds | ForEach-Object { $_ * 0.75 })
    $errorPt = @(for ($side = 0; $side -lt 4; $side++) { [Math]::Round($actual[$side] - $expected[$side], 2) })
    if ($errorPt.Where({ [Math]::Abs($_) -gt 1.5 }).Count) {
        throw "绘图区边界偏差超过 1.5 pt（$scenario），左上右下：$errorPt"
    }
    return @{ native = $expected; aaw = $actual; errorPt = $errorPt }
}

$powerPoint = New-Object -ComObject PowerPoint.Application
$deck = $powerPoint.Presentations.Open($report.saved, -1, 0, 0)
try {
    $slide = $deck.Slides.Item(1)
    $kinds = @(18, 8, 12)
    $bounds = @(for ($i = 0; $i -lt $kinds.Count; $i++) {
        $kind = $kinds[$i]
        $slotShapes = @($slide.Shapes | Where-Object { $_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq $kind })
        if ($slotShapes.Count -ne 1) { throw "未读取到唯一的原生占位符 $kind" }
        $shape = $slotShapes[0]
        $box = @($shape.Left, $shape.Top, $shape.Width, $shape.Height)
        for ($axis = 0; $axis -lt $box.Count; $axis++) {
            if ([Math]::Abs($box[$axis] - $report.boxes[$i][$axis] * 0.75) -gt 0.2) {
                throw "占位符 $kind 的位置或尺寸不一致"
            }
        }
        if ($kind -eq 8 -and (!$shape.HasChart -or $shape.Chart.SeriesCollection().Count -lt 1)) {
            throw '槽位中的原生图表或系列丢失'
        }
        if ($kind -eq 12 -and (!$shape.HasTable -or $shape.Table.Rows.Count -ne 3 -or $shape.Table.Columns.Count -ne 3)) {
            throw '槽位中的三行三列表格丢失'
        }
        [pscustomobject]@{ type = $kind; boundsPt = $box }
    })
    $chart = $slide.Shapes | Where-Object { $_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 8 }
    $valueAxis = $chart.Chart.Axes(2)
    $categoryAxis = $chart.Chart.Axes(1)
    Assert-ValueTicks $valueAxis $report.chartTicks '原始尺寸'
    Assert-Stroke $valueAxis.MajorGridlines.Format.Line $report.axisAppearance.grid '主网格线'
    $categoryCount = $chart.Chart.SeriesCollection(1).Points().Count
    $valueCount = $report.chartTicks.Count
    $minorCount = ($valueAxis.MaximumScale - $valueAxis.MinimumScale) / $valueAxis.MinorUnit - $valueCount + 1
    $tickPlacement = @{ 3 = 'out'; 4 = 'cross' }
    foreach ($spec in @(
        @{ axis = $categoryAxis; style = $report.axisAppearance.category; major = $categoryCount + 1; minor = $categoryCount },
        @{ axis = $valueAxis; style = $report.axisAppearance.value; major = $valueCount; minor = $minorCount }
    )) {
        Assert-Stroke $spec.axis.Format.Line $spec.style '坐标轴'
        if ($spec.style.major.count -ne $spec.major -or $spec.style.minor.count -ne $spec.minor -or
            ($spec.style.major.placements -join '') -ne $tickPlacement[[int]$spec.axis.MajorTickMark] -or
            ($spec.style.minor.placements -join '') -ne $tickPlacement[[int]$spec.axis.MinorTickMark]) {
            throw "刻度方向或数量不一致：$($spec.style | ConvertTo-Json -Compress)"
        }
    }
    $reference = Join-Path $directory 'PowerPoint 槽位.png'
    $slide.Export($reference, 'PNG', 1280, 720)
    $verification = [pscustomobject]@{
        preview = (Join-Path $report.work 'AAW 槽位.png')
        reference = $reference
        sha256 = (Get-FileHash -LiteralPath $report.saved).Hash.ToLowerInvariant()
        placeholders = $bounds
        axisAppearance = $report.axisAppearance
        plot = Compare-Plot $chart.Chart $report.axisAppearance.plot '原始尺寸'
        chartTicks = @{
            aaw = $report.chartTicks
            nativeMinimum = $valueAxis.MinimumScale
            nativeMaximum = $valueAxis.MaximumScale
            nativeMajorUnit = $valueAxis.MajorUnit
            nativeFontSize = $valueAxis.TickLabels.Font.Size
        }
    }
} finally { $deck.Close() }

foreach ($variant in $report.resizedTicks) {
    $deck = $powerPoint.Presentations.Open($report.saved, -1, 0, 0)
    try {
        $chart = $deck.Slides.Item(1).Shapes | Where-Object { $_.Type -eq 14 -and $_.PlaceholderFormat.Type -eq 8 }
        $chart.Height = $variant.height
        if ($variant.width) { $chart.Width = $variant.width }
        if ($variant.hideLegend) { $chart.Chart.HasLegend = $false }
        if ($variant.legend) { $chart.Chart.Legend.Position = @{ r = -4152; l = -4131; t = -4160 }[$variant.legend] }
        $axis = $chart.Chart.Axes(2)
        if ($variant.fontPt) { $axis.TickLabels.Font.Size = $variant.fontPt }
        $chart.Chart.Refresh()
        $scenario = "高度 $($variant.height)，宽度 $($chart.Width)，图例 $($variant.legend)，字号 $($variant.fontPt)"
        Assert-ValueTicks $axis $variant.ticks $scenario
        $variant.plot = Compare-Plot $chart.Chart $variant.plot $scenario
    } finally { $deck.Saved = -1; $deck.Close() }
}
if ((Get-FileHash -LiteralPath $report.saved).Hash -ne $verification.sha256) { throw '原始测试文稿改变' }
$verification | Add-Member -NotePropertyName resizedTicks -NotePropertyValue $report.resizedTicks
$verification | ConvertTo-Json -Depth 5
