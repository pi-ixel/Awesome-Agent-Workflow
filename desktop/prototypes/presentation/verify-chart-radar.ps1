param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [switch]$SwitchStyle,
    [switch]$ManualPlotFixture,
    [switch]$AutomaticPlotFixture,
    [switch]$NarrowPlotFixture,
    [switch]$ReferenceFixture
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '雷达图.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
if ($AutomaticPlotFixture -or $NarrowPlotFixture) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(-1)
    try {
        $deck.PageSetup.SlideWidth = 960
        $deck.PageSetup.SlideHeight = 540
        $layouts = @(
            @{ Title = $false; Legend = 0; Height = 380 }
            @{ Title = $true; Legend = 0; Height = 380 }
            @{ Title = $false; Legend = -4107; Height = 380 }
            @{ Title = $false; Legend = -4152; Height = 380 }
            @{ Title = $false; Legend = 0; Height = 230 }
            @{ Title = $true; Legend = -4107; Height = 380 }
        )
        if ($NarrowPlotFixture) {
            $layouts = @(foreach ($category in 'short', 'date', 'long', 'hidden', 'four') {
                foreach ($width in 250, 380) {
                    @{ Width = $width; Height = 380; Title = $false; Legend = 0; Category = $category }
                }
            })
        }
        $reference = @(foreach ($layout in $layouts) {
            $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
            $width = if ($layout.Width) { $layout.Width } else { 620 }
            $chart = $slide.Shapes.AddChart(-4151, 64, 54, $width, $layout.Height).Chart
            $chart.HasTitle = $layout.Title
            if ($layout.Title) { $chart.ChartTitle.Text = 'Operations' }
            $chart.HasLegend = [bool]$layout.Legend
            if ($layout.Legend) { $chart.Legend.Position = $layout.Legend }
            $axis = $chart.Axes(2)
            $axis.MinimumScale = 0
            $axis.MaximumScale = 9
            $axis.MajorUnit = 3
            if ($layout.Category -eq 'hidden') {
                $chart.Axes(1).TickLabelPosition = -4142
            }
            if ($layout.Category -in 'short', 'long', 'four') {
                $names = switch ($layout.Category) {
                    'short' { 'A', 'B', 'C', 'D', 'E' }
                    'long' { 'Integration', 'Compatibility', 'Responsiveness', 'Reliability', 'Accessibility' }
                    'four' { 'A', 'B', 'C', 'D' }
                }
                foreach ($i in 1..$chart.SeriesCollection().Count) {
                    $series = $chart.SeriesCollection().Item($i)
                    if ($layout.Category -eq 'four') { $series.Values = @(4, 6, 7, 8) }
                    $series.XValues = @($names)
                }
            }
            $plot = $chart.PlotArea
            [pscustomobject]@{
                width = $width
                height = $layout.Height
                # The COM plot bounds are relative to the chart's four-point inset.
                x = $plot.InsideLeft + 4 + $plot.InsideWidth / 2
                y = $plot.InsideTop + 4 + $plot.InsideHeight / 2
                diameter = $plot.InsideWidth
                wrapped = $layout.Category -eq 'long' -or ($layout.Category -eq 'date' -and $width -eq 250)
                hidden = $layout.Category -eq 'hidden'
            }
        })
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $reference | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $dir 'automatic-plot.json') -Encoding utf8
    $source
    return
}
if ($ManualPlotFixture) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(-1)
    try {
        $deck.PageSetup.SlideWidth = 960
        $deck.PageSetup.SlideHeight = 540
        foreach ($i in 1..3) {
            $slide = $deck.Slides.Add($i, 12)
            $axis = $slide.Shapes.AddChart(-4151, 64, 54, 620, 380).Chart.Axes(2)
            $axis.MinimumScale = 0
            $axis.MaximumScale = 9
            $axis.MajorUnit = 3
            $axis.MajorGridlines.Format.Line.ForeColor.RGB = 255
            $axis.MajorGridlines.Format.Line.Weight = 3
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    # PowerPoint's radar PlotArea exposes these coordinates as read-only via COM.
    $zip = [IO.Compression.ZipFile]::Open($source, 'Update')
    try {
        foreach ($i in 2..3) {
            $name = "ppt/charts/chart$i.xml"
            $entry = $zip.GetEntry($name)
            $reader = [IO.StreamReader]::new($entry.Open())
            try { $xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
            $width = if ($i -eq 2) { '0.55' } else { '0.32' }
            $bounds = '<c:layout><c:manualLayout><c:layoutTarget val="inner"/><c:xMode val="edge"/><c:yMode val="edge"/><c:x val="0.15"/><c:y val="0.1"/><c:w val="{0}"/><c:h val="0.6"/></c:manualLayout></c:layout>' -f $width
            $layout = [regex]::Match($xml, '<c:plotArea>(<c:layout(?:/>|>.*?</c:layout>))').Groups[1]
            if (!$layout.Success) { throw "Missing layout for chart $i" }
            $xml = $xml.Remove($layout.Index, $layout.Length).Insert($layout.Index, $bounds)
            $entry.Delete()
            $writer = [IO.StreamWriter]::new($zip.CreateEntry($name).Open())
            try { $writer.Write($xml) } finally { $writer.Dispose() }
        }
    } finally { $zip.Dispose() }
    $deck = $app.Presentations.Open($source, -1, 0, 0)
    try {
        foreach ($i in 2..3) {
            $slide = $deck.Slides.Item($i)
            $plot = $slide.Shapes.Item(1).Chart.PlotArea
            $diameter = if ($i -eq 2) { 228 } else { 198.4 }
            if ([Math]::Abs($plot.InsideWidth - $diameter) -gt .2 -or [Math]::Abs($plot.InsideHeight - $diameter) -gt .2) {
                throw "PowerPoint radar diameter mismatch on page $i"
            }
            $slide.Export((Join-Path $dir "powerpoint-$i.png"), 'PNG', 960, 540)
        }
    } finally { $deck.Close() }
    $source
    return
}
if ($SwitchStyle) {
    $fixture = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-radar-create'
    if ($LASTEXITCODE) { throw '创建雷达图样本失败' }
    $source = ($fixture | ConvertFrom-Json).saved
    $hash = (Get-FileHash -LiteralPath $source).Hash
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-radar-switch'
    if ($LASTEXITCODE) { throw '雷达图样式切换验收失败' }
    if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '切换修改了样本原件' }
    $saved = ($result | ConvertFrom-Json).saved
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Open($saved,-1,0,0)
    try {
        $chart = $deck.Slides.Item(1).Shapes.Item(1).Chart
        if ([int]$chart.ChartType -ne 82 -or
            ($chart.SeriesCollection(1).Values -join ',') -ne '4,6,8,7' -or
            ($chart.SeriesCollection(2).Values -join ',') -ne '8,8,9,8') {
            throw '重开后雷达图样式或系列数据有误'
        }
    } finally { $deck.Close() }
    [pscustomobject]@{ Source = $source; Saved = $saved } | ConvertTo-Json -Compress
    return
}
$app = New-Object -ComObject PowerPoint.Application
$types = -4151,81,82
$deck = $app.Presentations.Add(-1)
try {
    if ($ReferenceFixture) {
        $deck.PageSetup.SlideWidth = 960
        $deck.PageSetup.SlideHeight = 540
    }
    for ($i=0; $i -lt $types.Count; $i++) {
        $slide = $deck.Slides.Add($i+1,12)
        $chart = $slide.Shapes.AddChart($types[$i],80,42,610,388).Chart
        $series = $chart.SeriesCollection()
        while ($series.Count -gt 2) { $series.Item($series.Count).Delete() }
        while ($series.Count -lt 2) { $series.NewSeries() | Out-Null }
        for ($j=1; $j -le 2; $j++) {
            $item = $series.Item($j)
            $item.Name = @('当前','目标')[$j-1]
            $item.XValues = @('速度','质量','可靠性','覆盖','体验')
            $item.Values = @(@(8,4,6,3,5),@(6,8,7,7,9))[$j-1]
            $color = @(0xAF6B32,0x385FD4)[$j-1]
            if ($i -eq 2) { $item.Format.Fill.ForeColor.RGB = $color }
            else { $item.Format.Line.ForeColor.RGB = $color }
        }
        $chart.HasTitle = $true
        $chart.ChartTitle.Text = @('普通雷达图','标记雷达图','填充雷达图')[$i]
        $chart.HasLegend = $true
        $chart.Legend.Position = -4107
        $axis = $chart.Axes(2)
        $axis.MinimumScale = 0
        $axis.MaximumScale = 10
        $axis.MajorUnit = 2
        if ($ReferenceFixture) {
            $slide.Export((Join-Path $dir "powerpoint-$($i+1).png"), 'PNG', 1280, 720)
        } else {
            $slide.Export((Join-Path $dir "reference-$($i+1).png"), 'PNG', 1440, 810)
        }
    }
    $deck.SaveAs($source,24)
} finally { $deck.Close() }
if ($ReferenceFixture) {
    $source
    return
}
$hash = (Get-FileHash -LiteralPath $source).Hash
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-radar
if ($LASTEXITCODE) { throw '雷达图画布验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '雷达图验收原件被改写' }
$report = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($report.saved,-1,0,0)
try {
    for ($i=0; $i -lt $types.Count; $i++) {
        $chart = $deck.Slides.Item($i+1).Shapes.Item(1).Chart
        if ($chart.ChartType -ne $types[$i]) { throw '已有雷达图的原生类型丢失' }
    }
    $marker = $deck.Slides.Item(2).Shapes.Item(1).Chart
    if ($marker.Axes(2).MaximumScale -ne 12 -or $marker.SeriesCollection(1).MarkerStyle -ne 3 -or
        $marker.SeriesCollection(1).MarkerSize -ne 8) { throw '雷达图样式保存不一致' }
    $added = $deck.Slides.Item(4).Shapes.Item(1).Chart
    if ($added.ChartType -ne 82 -or @($added.SeriesCollection(1).Values)[2] -ne 9) {
        throw '新建填充雷达图的数据或类型不一致'
    }
    if ($deck.Slides.Item(4).Shapes.Item(2).Chart.ChartType -ne 81) { throw 'CLI 新建的标记雷达图类型不一致' }
    if ($deck.Slides.Item(4).Shapes.Item(3).Chart.ChartType -ne -4151) { throw 'CLI 新建的无标记雷达图类型不一致' }
} finally { $deck.Close() }
$before = [IO.Compression.ZipFile]::OpenRead($source)
$after = [IO.Compression.ZipFile]::OpenRead($report.saved)
try {
    foreach ($entry in $before.Entries | Where-Object FullName -Like 'ppt/embeddings/*') {
        if ($after.GetEntry($entry.FullName).Crc32 -ne $entry.Crc32) { throw '原雷达图的内嵌工作簿发生改写' }
    }
    $added = @($after.Entries | Where-Object { $_.FullName -like 'ppt/embeddings/*.xlsx' -and !$before.GetEntry($_.FullName) })
    if ($added.Count -ne 3) { throw '新建雷达图的内嵌工作簿不完整' }
    $hasValue = $false
    foreach ($entry in $added) {
        $workbook = [IO.Compression.ZipArchive]::new($entry.Open())
        try {
            $reader = [IO.StreamReader]::new($workbook.GetEntry('xl/worksheets/sheet1.xml').Open())
            try { $cells = [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
            if ($cells.SelectSingleNode("//*[local-name()='c' and @r='B4']/*[local-name()='v']").InnerText -eq '9') {
                $hasValue = $true
            }
        } finally { $workbook.Dispose() }
    }
    if (!$hasValue) { throw '修改后的雷达图数据未同步到内嵌工作簿' }
} finally { $after.Dispose(); $before.Dispose() }
foreach ($mode in 'gap','zero','span') {
    $sample = Join-Path $dir "雷达图空值-$mode.pptx"
    Copy-Item -LiteralPath $source -Destination $sample
    $zip = [IO.Compression.ZipFile]::Open($sample,[IO.Compression.ZipArchiveMode]::Update)
    try {
        foreach ($i in 1..3) {
            $name = "ppt/charts/chart$i.xml"
            $entry = $zip.GetEntry($name)
            $reader = [IO.StreamReader]::new($entry.Open())
            try { $chartXml = [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
            $points = $chartXml.SelectNodes("(//*[local-name()='ser'])[2]/*[local-name()='val']//*[local-name()='pt' and (@idx='2' or @idx='4')]")
            if ($points.Count -ne 2) { throw '验收样本缺少原始图表点' }
            foreach ($point in $points) { $null = $point.ParentNode.RemoveChild($point) }
            $chartXml.SelectSingleNode("//*[local-name()='dispBlanksAs']").SetAttribute('val',$mode)
            $chartXml.SelectSingleNode("//*[local-name()='valAx']/*[local-name()='scaling']/*[local-name()='min']").SetAttribute('val','-4')
            $entry.Delete()
            $writer = [IO.StreamWriter]::new($zip.CreateEntry($name).Open())
            try { $chartXml.Save($writer) } finally { $writer.Dispose() }
        }
    } finally { $zip.Dispose() }
    $sampleHash = (Get-FileHash -LiteralPath $sample).Hash
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge chart-radar-blanks
    if ($LASTEXITCODE) { throw "雷达图空值模式 $mode 验收失败" }
    if ((Get-FileHash -LiteralPath $sample).Hash -ne $sampleHash) { throw '雷达图空值样本原件被改写' }
    $comparison = $result | ConvertFrom-Json
    $native = $app.Presentations.Open($comparison.saved,-1,0,0)
    try {
        $nativeChart = $native.Slides.Item(3).Shapes.Item(1).Chart
        if ($nativeChart.DisplayBlanksAs -ne @{gap=1;zero=2;span=3}[$comparison.display] -or
            $nativeChart.Axes(2).MinimumScale -ne -4) {
            throw 'PowerPoint 重开后的空值模式或轴下限不正确'
        }
    } finally { $native.Close() }
    $zip = [IO.Compression.ZipFile]::OpenRead($comparison.saved)
    try {
        $reader = [IO.StreamReader]::new($zip.GetEntry('ppt/charts/chart3.xml').Open())
        try { $chartXml = [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
        $points = $chartXml.SelectNodes("(//*[local-name()='ser'])[2]/*[local-name()='val']//*[local-name()='pt' and (@idx='2' or @idx='4')]")
        if ($points.Count -ne 0) { throw '切换空值显示时不应改写原生数据' }
    } finally { $zip.Dispose() }
}
$report | ConvertTo-Json -Compress
