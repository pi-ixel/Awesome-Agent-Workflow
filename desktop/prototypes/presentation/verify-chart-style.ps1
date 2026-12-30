param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory, ParameterSetName='RoundTrip')][string]$OfficeCli,
    [switch]$Line,
    [switch]$Labels,
    [Parameter(Mandatory, ParameterSetName='LegendKey')][switch]$LegendKeyFixture,
    [Parameter(Mandatory, ParameterSetName='LabelFonts')][switch]$LabelFontsFixture,
    [Parameter(ParameterSetName='LabelFonts')][switch]$ColumnSigns,
    [Parameter(ParameterSetName='LabelFonts')][switch]$BarSigns,
    [Parameter(Mandatory, ParameterSetName='LabelAnchor')][switch]$LabelAnchorFixture,
    [Parameter(Mandatory, ParameterSetName='BubbleShading')][switch]$BubbleShadingFixture
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '原生图表样式.pptx'
$oracle = Join-Path $dir 'OfficeCLI 样式对照.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
if ($BubbleShadingFixture) {
    try {
        foreach ($index in 1..2) {
            $slide = $deck.Slides.Add($index, 12)
            $chart = $slide.Shapes.AddChart(15, 32, 24, 560, 360).Chart
            $chart.HasTitle = $false
            $chart.HasLegend = $false
            $series = $chart.SeriesCollection(1)
            $series.Format.Fill.Solid()
            $series.Format.Fill.ForeColor.RGB = 0x3856C0
            if ($index -eq 2) {
                $chart.ChartType = 87
                $point = $chart.SeriesCollection(1).Points(1)
                $point.Format.Fill.Solid()
                $point.Format.Fill.ForeColor.RGB = 0x3856C0
                $point.Format.Fill.Transparency = 0.5
            }
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $source
    return
}
if ($LabelAnchorFixture) {
    try {
        foreach ($index in 1..2) {
            $slide = $deck.Slides.Add($index, 12)
            $chart = $slide.Shapes.AddChart(5, 64, 54, 620, 380).Chart
            $chart.HasTitle = $false
            $chart.HasLegend = $false
            $series = $chart.SeriesCollection(1)
            $series.ApplyDataLabels()
            $label = $series.Points(1).DataLabel
            $label.Text = 'QA 2'
            $label.ShowLegendKey = $true
            $label.Font.Name = 'Arial'
            $label.Font.Size = 20
            $label.Position = -4108
            $label.Width = 145
            $label.Left = $label.Left - 12
            $label.Top = $label.Top - 12
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $zip = [System.IO.Compression.ZipFile]::Open($source, [System.IO.Compression.ZipArchiveMode]::Update)
    try {
        $entry = $zip.GetEntry('ppt/charts/chart1.xml')
        $reader = [System.IO.StreamReader]::new($entry.Open())
        try { $native = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $xml = [xml]$native
        $label = $xml.SelectSingleNode("//*[local-name()='dLbl'][*[local-name()='tx']]")
        $position = $label.SelectSingleNode("*[local-name()='dLblPos']")
        $position.SetAttribute('val', 'ctr')
        $offset = $label.SelectSingleNode("*[local-name()='layout']/*[local-name()='manualLayout']/*[local-name()='x']")
        foreach ($index in 1..2) {
            $offset.SetAttribute('val', @('-0.02', '0.02')[$index - 1])
            $part = "ppt/charts/chart$index.xml"
            $zip.GetEntry($part).Delete()
            $writer = [System.IO.StreamWriter]::new($zip.CreateEntry($part).Open())
            try { $writer.Write($xml.OuterXml) } finally { $writer.Dispose() }
        }
    } finally { $zip.Dispose() }
    $deck = $app.Presentations.Open($source, -1, 0, 0)
    try {
        $reference = foreach ($index in 1..2) {
            $label = $deck.Slides.Item($index).Shapes.Item(1).Chart.SeriesCollection(1).Points(1).DataLabel
            @{ x = $label.Left; y = $label.Top; width = $label.Width }
        }
        $reference | ConvertTo-Json -AsArray | Set-Content -LiteralPath "$source.json" -Encoding utf8
    } finally { $deck.Close() }
    $source
    return
}
if ($LabelFontsFixture) {
    try {
        if ($ColumnSigns -and $BarSigns) { throw '每次只生成一种图表方向的样本' }
        $signedAxes = $ColumnSigns -or $BarSigns
        $chartType = if ($BarSigns) { 57 } else { 51 }
        $deck.PageSetup.SlideWidth = 960
        $deck.PageSetup.SlideHeight = 540
        $fonts = @(
            @{ Face = 'Arial'; Size = 10; Text = 'QA 2' }
            @{ Face = 'Arial'; Size = 20; Text = 'QA 2' }
            @{ Face = 'Times New Roman'; Size = 16; Text = 'QA 2' }
            @{ Face = 'Microsoft YaHei'; Size = 14; Text = '交付 2' }
        )
        foreach ($font in $fonts) {
            $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
            $chart = $slide.Shapes.AddChart($chartType, 64, 54, 620, 380).Chart
            $chart.HasTitle = $false
            $chart.HasLegend = $false
            $chart.Axes(2).MaximumScale = 20
            $series = $chart.SeriesCollection(1)
            if ($signedAxes) {
                $chart.Axes(2).MinimumScale = -20
                $chart.Axes(2).ReversePlotOrder = $slide.SlideIndex % 2 -eq 0
                $value = if ($slide.SlideIndex -le 2) { 4 } else { -4 }
                $series.Values = @($value, 3, 2, 1)
            }
            $series.Format.Fill.ForeColor.RGB = 255
            $series.ApplyDataLabels()
            $series.DataLabels().ShowLegendKey = $true
            $label = $series.Points(1).DataLabel
            $label.Text = $font.Text
            $label.ShowLegendKey = -not $BarSigns -or $slide.SlideIndex -gt 2
            $label.Font.Name = $font.Face
            $label.Font.Size = $font.Size
            $label.Font.Color = 0
            if ($signedAxes) { $label.Width = 145 }
            $label.Left = if ($BarSigns) { 170 } else { 44 }
            $label.Top = if ($signedAxes) { 31 } else { 27 }
            if (-not $signedAxes) { $label.Width = 145 }
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $deck = $app.Presentations.Open($source, -1, 0, 0)
    try {
        $reference = foreach ($index in 1..4) {
            $chart = $deck.Slides.Item($index).Shapes.Item(1).Chart
            $label = $chart.SeriesCollection(1).Points(1).DataLabel
            $case = @{ top = $label.Top }
            if ($ColumnSigns) {
                $case.upward = $index -in @(1, 4)
                $fraction = if ($case.upward) { 0.4 } else { 0.6 }
                $case.tip = $chart.PlotArea.InsideTop + $chart.PlotArea.InsideHeight * $fraction
            }
            if ($BarSigns) {
                $point = $chart.SeriesCollection(1).Points(1)
                $case.left = $label.Left
                $case.rightward = $index -in @(1, 4)
                $case.tipX = if ($case.rightward) { $point.Left + $point.Width } else { $point.Left }
                $case.centerY = $point.Top + $point.Height / 2
                $case.legendKey = $label.ShowLegendKey -eq $true
            }
            $case
        }
        $reference | ConvertTo-Json -AsArray | Set-Content -LiteralPath "$source.json" -Encoding utf8
    } finally { $deck.Close() }
    $source
    return
}
if ($LegendKeyFixture) {
    try {
        foreach ($type in 51, 65, 5) {
            $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
            $chart = $slide.Shapes.AddChart($type, 55, 65, 600, 350).Chart
            $chart.HasLegend = $false
            $series = $chart.SeriesCollection(1)
            $series.ApplyDataLabels()
            $series.DataLabels().ShowValue = $true
            $series.DataLabels().ShowLegendKey = $true
            $series.Points(2).DataLabel.ShowLegendKey = $false
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $source
    return
}
try {
    $slide = $deck.Slides.Add(1,12)
    $type = if ($Line) { 65 } else { 51 }
    $frame = $slide.Shapes.AddChart($type,64,54,620,380)
    $frame.Chart.HasTitle = -1
    $frame.Chart.ChartTitle.Text = '交付进展'
    if ($Labels) {
        $first = $frame.Chart.SeriesCollection(1)
        $first.ApplyDataLabels(2)
        $first.DataLabels().ShowCategoryName = $true
        $first.DataLabels().Separator = ' · '
        $first.Points(1).DataLabel.Text = '已验收'
        $first.Points(3).DataLabel.NumberFormat = '0.0%'
        $first.Points(3).DataLabel.NumberFormatLinked = $false
    }
    $deck.SaveAs($source,24)
    $slide.Export((Join-Path $dir 'reference-1.png'),'PNG',960,540)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $source).Hash
Copy-Item -LiteralPath $source -Destination $oracle
$properties = if ($Line) {
    @('--prop','marker=triangle:8:C05533','--prop','smooth=false')
} elseif ($Labels) {
    @('--prop','dataLabels=value,category,series','--prop','dataLabels.separator= / ','--prop','labelPos=insideEnd','--prop','labelFont=12:235E97:true','--prop','dataLabels.numFmt="¥"#,##0.00')
} else {
    @('--prop','title=交付 & 验收','--prop','legend=left','--prop','axisMin=-4','--prop','axisMax=20','--prop','majorUnit=4','--prop','colors=3566A3,7E5AAF','--prop','gapwidth=100','--prop','gridlines=false')
}
& $OfficeCli set $oracle '/slide[1]/chart[1]' @properties | Out-Null
if ($LASTEXITCODE) { throw 'OfficeCLI 图表样式命令失败' }
& $OfficeCli close $oracle | Out-Null

$mode = if ($Line) { 'chart-line-style' } elseif ($Labels) { 'chart-labels' } else { 'chart-style' }
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
if ($LASTEXITCODE) { throw '图表样式画布验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '样本原件被修改' }
$report = $report | ConvertFrom-Json
function Read-Chart([string]$Path, [string]$Image) {
    $deck = $app.Presentations.Open($Path,-1,0,0)
    try {
        $slide = $deck.Slides.Item(1)
        if ($Image) { $slide.Export($Image,'PNG',960,540) }
        $shape = $slide.Shapes.Item(1)
        $chart = $shape.Chart
        $series = $chart.SeriesCollection()
        $axis = $chart.Axes(2)
        $result = [ordered]@{
            Title = $chart.ChartTitle.Text
            Frame = @($shape.Left, $shape.Top, $shape.Width, $shape.Height)
            Kind = [int]$chart.ChartType
            Categories = @($series.Item(1).XValues)
            Series = @(for ($index = 1; $index -le $series.Count; $index++) {
                [pscustomobject]@{name=$series.Item($index).Name; values=@($series.Item($index).Values)}
            })
            Legend = [int]$chart.Legend.Position
            Scale = @($axis.MinimumScale,$axis.MaximumScale,$axis.MajorUnit)
            Gridlines = [bool]$axis.HasMajorGridlines
        }
        if ($Line) {
            $result.LineStyles = @(for ($i = 1; $i -le $series.Count; $i++) {
                $item = $series.Item($i)
                [pscustomobject]@{Marker=[int]$item.MarkerStyle; Size=[int]$item.MarkerSize; Color=$item.MarkerBackgroundColor; Smooth=[bool]$item.Smooth}
            })
        } else {
            $result.Colors = @($series.Item(1).Format.Fill.ForeColor.RGB,$series.Item(2).Format.Fill.ForeColor.RGB)
            $result.GapWidth = [int]$chart.ChartGroups(1).GapWidth
        }
        if ($Labels) {
            $result.DataLabels = @(for ($i = 1; $i -le $series.Count; $i++) {
                $item = $series.Item($i)
                if (!$item.HasDataLabels) { continue }
                $itemLabels = $item.DataLabels()
                $label = $item.Points(2).DataLabel
                [pscustomobject]@{
                    Value=[bool]$itemLabels.ShowValue
                    Category=[bool]$itemLabels.ShowCategoryName
                    Series=[bool]$itemLabels.ShowSeriesName
                    Text=$label.Text
                    FirstText=$item.Points(1).DataLabel.Text
                    Position=[int]$label.Position
                    Size=$label.Font.Size
                    Bold=[bool]$label.Font.Bold
                    Color=[int]$label.Font.Color
                    Separator=$itemLabels.Separator
                    NumberFormat=$label.NumberFormat
                    NumberFormatLinked=[bool]$label.NumberFormatLinked
                    ThirdText=$item.Points(3).DataLabel.Text
                    ThirdNumberFormat=$item.Points(3).DataLabel.NumberFormat
                }
            })
        }
        [pscustomobject]$result
    } finally { $deck.Close() }
}
$powerPointImage = Join-Path (Split-Path -Parent $report.saved) 'PowerPoint 图表.png'
$actual = Read-Chart $report.saved $powerPointImage
$expected = Read-Chart $oracle
if ($Line) {
    $expected.LineStyles[1] = [pscustomobject]@{Marker=1; Size=10; Color=0xB06A37; Smooth=$true}
}
if (($actual | ConvertTo-Json -Depth 8 -Compress) -cne ($expected | ConvertTo-Json -Depth 8 -Compress)) {
    throw "PowerPoint 重开的图表与 OfficeCLI 对照不同：`n$($actual | ConvertTo-Json -Depth 5)`n$($expected | ConvertTo-Json -Depth 5)"
}
$colors = @(0xA36635, 0xAF5A7E)
if (!$Line -and !$Labels -and ($actual.Title -cne '交付 & 验收' -or $actual.Gridlines -or $actual.GapWidth -ne 100 -or
    ($actual.Scale -join ',') -cne '-4,20,4' -or ($actual.Colors -join ',') -ne ($colors -join ','))) {
    throw "PowerPoint 重开的样式不完整：$($actual | ConvertTo-Json -Depth 5)"
}
if ($Labels -and ($actual.DataLabels.Count -lt 2 -or $actual.DataLabels[0].FirstText -cne '已验收' -or
    $actual.DataLabels[0].Series -or !$actual.DataLabels[1].Series -or $actual.DataLabels[1].Size -ne 12 -or
    !$actual.DataLabels[1].Bold -or $actual.DataLabels[1].Color -ne 0x975E23 -or
    $actual.DataLabels[1].Text -notmatch '¥4\.40$' -or $actual.DataLabels[1].NumberFormatLinked -or
    $actual.DataLabels[0].ThirdNumberFormat -cne '0.0%')) {
    throw "PowerPoint 重开的数据标签不完整：$($actual.DataLabels | ConvertTo-Json -Depth 5)"
}
$original = Read-Chart $source
if (($actual.Series | ConvertTo-Json -Depth 6 -Compress) -cne ($original.Series | ConvertTo-Json -Depth 6 -Compress) -or
    ($actual.Categories -join '|') -cne ($original.Categories -join '|')) {
    throw '图表样式编辑改变了原类别、系列或数值'
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
$before = [IO.Compression.ZipFile]::OpenRead($source)
$after = [IO.Compression.ZipFile]::OpenRead($report.saved)
try {
    $chartPath = 'ppt/charts/chart1.xml'
    if ($Labels) {
        $reader = [IO.StreamReader]::new($after.GetEntry($chartPath).Open())
        try { [xml]$chartXml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $graphLabels = $chartXml.SelectSingleNode("//*[local-name()='barChart']/*[local-name()='dLbls']")
        $numberFormat = $graphLabels.SelectSingleNode("*[local-name()='numFmt']")
        if ($numberFormat.GetAttribute('formatCode') -cne '"¥"#,##0.00' -or
            $numberFormat.GetAttribute('sourceLinked') -cne '0') {
            throw '图表 XML 未保存原样的格式代码或未切断格式联动'
        }
    }
    foreach ($entry in $before.Entries) {
        if ($entry.FullName -eq $chartPath) { continue }
        $result = $after.GetEntry($entry.FullName)
        if (!$result -or $result.Crc32 -ne $entry.Crc32 -or $result.Length -ne $entry.Length) {
            throw "图表样式改动触及非图表部件：$($entry.FullName)"
        }
    }
} finally {
    $after.Dispose()
    $before.Dispose()
}
[pscustomobject]@{Saved=$report.saved; Canvas=$report.canvas; PowerPoint=$powerPointImage; OfficeCli=$oracle; Style=$actual} | ConvertTo-Json -Depth 8 -Compress
