param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$Layout)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '图表数据表.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $kinds = if ($Layout) { 88, 91, 51, 51, 51, 51 } else { 51, 57, 65, 1 }
    foreach ($kind in $kinds) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart($kind, 64, 54, 620, 380).Chart
        if ($Layout) {
            $chart.PlotArea.Format.Line.Visible = -1
            $chart.PlotArea.Format.Line.ForeColor.RGB = 0x996622
            if ($slide.SlideIndex -in 3, 4) {
                $series = $chart.SeriesCollection(3)
                $series.ChartType = 65
                if ($slide.SlideIndex -eq 4) { $series.AxisGroup = 2 }
            }
        }
        $chart.HasDataTable = $true
        if (!$Layout -and $kind -eq 51) {
            $chart.DataTable.Font.Size = 16
            $chart.DataTable.Font.Color = 16711680
        }
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
if ($Layout) {
    # PowerPoint can open a saved manual layout with a table, but COM rejects changing the plot bounds in this state.
    $archive = [IO.Compression.ZipFile]::Open($source, [IO.Compression.ZipArchiveMode]::Update)
    try {
        foreach ($index in 5, 6) {
            $name = "ppt/charts/chart$index.xml"
            $entry = $archive.GetEntry($name)
            $reader = [IO.StreamReader]::new($entry.Open())
            try { [xml]$markup = $reader.ReadToEnd() } finally { $reader.Dispose() }
            $namespace = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
            $height = if ($index -eq 5) { '0.45' } else { '0.78' }
            $manager = [Xml.XmlNamespaceManager]::new($markup.NameTable)
            $manager.AddNamespace('c', $namespace)
            $plot = $markup.SelectSingleNode('//c:plotArea', $manager)
            $layoutNode = $plot.SelectSingleNode('c:layout', $manager)
            if (!$layoutNode) {
                $layoutNode = $markup.CreateElement('c', 'layout', $namespace)
                $null = $plot.PrependChild($layoutNode)
            }
            $layoutNode.InnerXml = @"
<c:manualLayout xmlns:c="$namespace"><c:layoutTarget val="inner"/><c:xMode val="edge"/><c:yMode val="edge"/><c:x val="0.17"/><c:y val="0.08"/><c:w val="0.59"/><c:h val="$height"/></c:manualLayout>
"@
            $entry.Delete()
            $writer = [IO.StreamWriter]::new($archive.CreateEntry($name).Open())
            try { $writer.Write($markup.OuterXml) } finally { $writer.Dispose() }
        }
    } finally { $archive.Dispose() }
    $deck = $app.Presentations.Open($source, -1, 0, 0)
    try {
        $geometry = foreach ($slide in $deck.Slides) {
            $chart = $slide.Shapes.Item(1).Chart
            $plot = $chart.PlotArea
            @{ Page = $slide.SlideIndex; Plot = @($plot.InsideLeft, $plot.InsideTop, $plot.InsideWidth, $plot.InsideHeight) }
        }
    } finally { $deck.Close() }
    $geometry | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath (Join-Path $dir 'geometry.json') -Encoding utf8NoBOM
    $hash = (Get-FileHash -LiteralPath $source).Hash
    $report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-data-table-layout
    if ($LASTEXITCODE) { throw '图表数据表布局回归失败' }
    if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '原件已发生变化' }
    $report
    return
}
$hash = (Get-FileHash -LiteralPath $source).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-data-table
if ($LASTEXITCODE) { throw '图表数据表回归失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '原件已发生变化' }
$saved = ($report | ConvertFrom-Json).saved
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    $chart = $deck.Slides.Item(1).Shapes.Item(1).Chart
    if (!$chart.HasDataTable -or $chart.DataTable.ShowLegendKey -or $chart.DataTable.HasBorderVertical -or
        !$chart.DataTable.HasBorderHorizontal -or !$chart.DataTable.HasBorderOutline -or
        $chart.DataTable.Font.Size -ne 16 -or $chart.DataTable.Font.Color -ne 16711680) {
        throw 'PowerPoint 重开后的数据表边框、标记或字体不符'
    }
    foreach ($index in 2..4) {
        if (!$deck.Slides.Item($index).Shapes.Item(1).Chart.HasDataTable) {
            throw "PowerPoint 重开第 $index 页未保留图表数据表"
        }
    }
} finally { $deck.Close() }
$report
