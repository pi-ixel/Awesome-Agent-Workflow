param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$Overlay, [switch]$Typography, [switch]$TitleTypography, [switch]$TitleEffects)
$ErrorActionPreference = 'Stop'
if ($TitleEffects) { $TitleTypography = $true }
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $directory '隐藏部分图例.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $slide = $deck.Slides.Add(1, 12)
    $types = @(51, 5, 4)
    for ($i = 0; $i -lt $types.Count; $i++) {
        $chart = $slide.Shapes.AddChart($types[$i], 12 + 230 * $i, 12, 220, 220).Chart
        $chart.HasLegend = -1
        $chart.Legend.Position = -4152
        $chart.Legend.LegendEntries().Item(2).Delete()
        if ($Overlay) {
            $chart.Legend.IncludeInLayout = ($i -ne 0)
            $chart.PlotArea.Format.Fill.Solid()
            $chart.PlotArea.Format.Fill.ForeColor.RGB = 0xEEDCC5
        }
        if ($i -eq 0) {
            $chart.SeriesCollection(1).Name = 'Northern Region'
            $chart.Legend.Font.Size = 15
            $chart.Axes(1).TickLabels.Font.Size = 18
            $chart.Axes(2).TickLabels.Font.Size = 12
            if ($TitleTypography) {
                $chart.HasTitle = $true
                $chart.ChartTitle.Text = '标题字体'
            }
        } elseif ($i -eq 1) {
            $chart.SeriesCollection(1).XValues = @('第一季度项目阶段', '第二季度', '第三季度', '第四季度')
        } else {
            $chart.SeriesCollection(1).Name = 'Quarterly delivery'
        }
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
if ($TitleTypography) {
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::Open($source, [IO.Compression.ZipArchiveMode]::Update)
    try {
        $name = 'ppt/charts/chart1.xml'
        $entry = $zip.GetEntry($name)
        $reader = [IO.StreamReader]::new($entry.Open())
        try { $xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $rich = '<c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1800" b="1"><a:solidFill><a:srgbClr val="773311"/></a:solidFill><a:latin typeface="Arial"/></a:rPr><a:t xml:space="preserve">进度 </a:t></a:r><a:r><a:rPr sz="1600" i="1" u="sng"><a:solidFill><a:srgbClr val="226644"/></a:solidFill><a:latin typeface="Courier New"/></a:rPr><a:t>Alpha</a:t></a:r></a:p><a:p><a:r><a:t>结论 Beta</a:t></a:r></a:p></c:rich>'
        if ($TitleEffects) {
            $rich = $rich.Replace('<a:lstStyle/><a:p>', '<a:lstStyle/><a:p><a:pPr><a:defRPr><a:effectLst><a:glow rad="25400"><a:srgbClr val="22AA77"/></a:glow></a:effectLst></a:defRPr></a:pPr>')
            $rich = $rich.Replace('<a:latin typeface="Arial"/>', '<a:effectLst><a:glow rad="38100"><a:srgbClr val="FF8800"><a:alpha val="70000"/></a:srgbClr></a:glow></a:effectLst><a:latin typeface="Arial"/>')
            $rich = $rich.Replace('<a:latin typeface="Courier New"/>', '<a:effectLst><a:glow rad="25400"><a:srgbClr val="BB00CC"/></a:glow></a:effectLst><a:latin typeface="Courier New"/>')
        }
        $xml = [regex]::new('(?s)<c:rich>.*?</c:rich>').Replace($xml, $rich, 1)
        $entry.Delete()
        $writer = [IO.StreamWriter]::new($zip.CreateEntry($name).Open())
        try { $writer.Write($xml) } finally { $writer.Dispose() }
    } finally { $zip.Dispose() }
}
$hash = (Get-FileHash -LiteralPath $source).Hash
$mode = if ($TitleEffects) { 'chart-title-effects' } elseif ($TitleTypography) { 'chart-title-typography' } elseif ($Typography) { 'chart-legend-typography' } elseif ($Overlay) { 'chart-legend-overlay' } else { 'chart-hidden-legend' }
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $directory $edge $mode
if ($LASTEXITCODE) { throw '图例条目验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '原文件发生变化' }
$report = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($report.saved, -1, 0, 0)
try {
    $slide = $deck.Slides.Item(1)
    if ($TitleEffects) {
        $first = $slide.Shapes.Item(1).Chart
        if (!$first.HasTitle -or $first.Legend.Font.Size -ne 15) { throw 'PowerPoint 重开的标题或图例不符' }
        $sample = Join-Path $directory '特效重存.pptx'
        $deck.SaveCopyAs($sample,24)
        try {
            $zip = [IO.Compression.ZipFile]::OpenRead($sample)
            try {
                $reader = [IO.StreamReader]::new($zip.GetEntry('ppt/charts/chart1.xml').Open())
                try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
                $runs = $xml.chartSpace.chart.title.tx.rich.p[0].r
                $glow = $runs[0].rPr.effectLst.glow
                $shadow = $runs[0].rPr.effectLst.outerShdw
                $secondEffects = $runs[1].rPr.SelectSingleNode("*[local-name()='effectLst']")
                if ($glow.rad -ne '50800' -or $glow.srgbClr.val -ne 'FF8800' -or $glow.srgbClr.alpha.val -ne '70000' -or
                    $shadow.blurRad -ne '38100' -or $shadow.dist -ne '101600' -or $shadow.dir -ne '5400000' -or
                    $shadow.srgbClr.val -ne '0044CC' -or $shadow.srgbClr.alpha.val -ne '80000' -or $runs[1].rPr.i -ne '1' -or
                    $null -eq $secondEffects -or $secondEffects.HasChildNodes) {
                    throw 'PowerPoint 重存的发光、阴影或斜体不符'
                }
            } finally { $zip.Dispose() }
        } finally { Remove-Item -LiteralPath $sample }
        $result
        return
    }
    if ($TitleTypography) {
        $first = $slide.Shapes.Item(1).Chart
        $added = $slide.Shapes.Item(4).Chart
        $lines = @($first.ChartTitle.Text -split '[\r\n\v]+' | Where-Object { $_ })
        if ($lines.Count -ne 2 -or $lines[0] -ne '更新 Alpha 暂定' -or $lines[1] -ne '结论 Beta' -or
            $first.ChartTitle.Font.Size -ne 20 -or $first.ChartTitle.Font.Name -ne 'Times New Roman' -or
            $first.ChartTitle.Font.Color -ne 0x995533 -or
            $first.Legend.Font.Size -ne 15 -or $added.ChartTitle.Font.Size -ne 11) {
            throw 'PowerPoint 重开后的标题文字、字体或图例不符'
        }
        $zip = [IO.Compression.ZipFile]::OpenRead($report.saved)
        try {
            $reader = [IO.StreamReader]::new($zip.GetEntry('ppt/charts/chart1.xml').Open())
            try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
            $paragraphs = @($xml.chartSpace.chart.title.tx.rich.p)
            if ($paragraphs.Count -ne 2 -or $paragraphs[0].r[0].t.'#text' -ne '更新 Alpha ' -or
                $paragraphs[0].r[0].rPr.b -ne '1' -or
                $paragraphs[0].r[1].t -ne '暂定' -or $paragraphs[0].r[1].rPr.i -ne '1' -or
                $paragraphs[0].r[1].rPr.u -ne 'sng' -or $paragraphs[0].r[1].rPr.sz -ne '1800' -or
                $paragraphs[0].r[1].rPr.solidFill.srgbClr.val -ne '117744' -or
                $paragraphs[0].r[1].rPr.latin.typeface -ne 'Arial') {
                throw '保存时丢失富文本段落、斜体或下划线'
            }
        } finally { $zip.Dispose() }
        $result
        return
    }
    if ($Typography) {
        $first = $slide.Shapes.Item(1).Chart
        $pie = $slide.Shapes.Item(2).Chart
        $added = $slide.Shapes.Item(4).Chart
        if ($first.Legend.Font.Size -ne 16 -or $first.Legend.Font.Name -ne 'Times New Roman' -or
            $first.Legend.Font.Color -ne 0x996633 -or $first.Legend.Position -ne -4107 -or
            $first.Legend.LegendEntries().Count -ne 2 -or $first.Axes(1).TickLabels.Font.Size -ne 18 -or
            $pie.Legend.Font.Size -ne 12.5 -or $pie.Legend.Font.Color -ne 0x335588 -or
            $added.Legend.Font.Size -ne 11 -or $added.Legend.Font.Name -ne 'Arial') {
            throw 'PowerPoint 重开后的图例字体、位置或可见条目不符'
        }
        $result
        return
    }
    if ($Overlay) {
        for ($i = 1; $i -le 4; $i++) {
            $chart = $slide.Shapes.Item($i).Chart
            if (!$chart.HasLegend -or $chart.Legend.IncludeInLayout) {
                throw "PowerPoint 重开后图表 $i 的图例未处于叠放模式"
            }
        }
        $result
        return
    }
    $counts = @(2, 3, 2)
    for ($i = 0; $i -lt $counts.Count; $i++) {
        $chart = $slide.Shapes.Item($i + 1).Chart
        if ($chart.Legend.LegendEntries().Count -ne $counts[$i]) {
            throw "PowerPoint 重开后图表 $($i + 1) 的图例数量错误"
        }
    }
    $first = $slide.Shapes.Item(1).Chart
    if ($first.ChartTitle.Text -ne '保留隐藏的图例条目' -or $first.SeriesCollection().Count -ne 3) {
        throw '保存后的图表标题或数据系列不符'
    }
    if ($first.Legend.Font.Size -ne 15 -or $first.Axes(1).TickLabels.Font.Size -ne 18 -or
        $first.Axes(2).TickLabels.Font.Size -ne 12) {
        throw '保存后的图例或刻度字号不符'
    }
} finally { $deck.Close() }
$result
