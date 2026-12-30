param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$OfficeCli,
    [ValidateSet('area','areaStacked','areaPercentStacked')][string]$Type = 'area',
    [switch]$SeriesRoundTrip,
    [switch]$WithoutCache,
    [switch]$DateCategories,
    [switch]$SeriesOutline
)
$ErrorActionPreference = 'Stop'
if ($WithoutCache -or $DateCategories -or $SeriesOutline) { $SeriesRoundTrip = $true }
if (!$SeriesRoundTrip -and !$OfficeCli) {
    throw '请提供 OfficeCLI 路径，或使用 -SeriesRoundTrip 验证本机面积图系列'
}
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '面积图.pptx'
$oracle = Join-Path $dir 'OfficeCLI 面积图.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
$nativeType = @{area=1;areaStacked=76;areaPercentStacked=77}[$Type]
if ($SeriesRoundTrip) {
    try {
        # 面积图原生模板使用日期，柱形模板使用文本类别。
        $templateType = if ($DateCategories) { $nativeType } else { 51 }
        $chart = $deck.Slides.Add(1,12).Shapes.AddChart($templateType,64,54,620,380).Chart
        $chart.ChartType = $nativeType
        if ($DateCategories) { $chart.Axes(1).CategoryType = 3 }
        $chart.HasLegend = $true
        $series = $chart.SeriesCollection()
        while ($series.Count -gt 2) { $series.Item($series.Count).Delete() }
        $first = $series.Item(1)
        $second = $series.Item(2)
        $categories = $second.XValues -join ','
        $categoryFormat = $chart.Axes(1).TickLabels.NumberFormat
        $fill = $second.Format.Fill
        $fill.TwoColorGradient(1, 1)
        $fill.GradientStops.Item(1).Color.RGB = 0x4B290F
        $fill.GradientStops.Item(2).Color.RGB = 0xDDC574
        if ($SeriesOutline) {
            $line = $second.Format.Line
            $line.Visible = -1
            $line.ForeColor.RGB = 0xC000DA
            $line.Weight = 2
        }
        $firstExpected = @{Name=$first.Name; Colors=@(0x4059A3, 0x36BCEE); Values=@($first.Values)}
        $retained = @{Name=$second.Name; Colors=@(0x4B290F, 0xDDC574); Values=@($second.Values)}
        $budget = @(for ($index=0; $index -lt $retained.Values.Count; $index++) { @(21,10,18)[$index % 3] })
        $null = $deck.SaveAs($source,24)
    } finally { $deck.Close() }
    try {
        if ($WithoutCache) {
            $zip = [IO.Compression.ZipFile]::Open($source, 'Update')
            try {
                $entry = $zip.GetEntry('ppt/charts/chart1.xml')
                $reader = [IO.StreamReader]::new($entry.Open())
                try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
                $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
                $ns.AddNamespace('c', 'http://schemas.openxmlformats.org/drawingml/2006/chart')
                $caches = $xml.SelectNodes('//c:ser//c:strCache | //c:ser//c:numCache', $ns)
                if ($caches.Count -lt 4) { throw '原生面积图缺少预期的系列缓存' }
                foreach ($cache in $caches) { $null = $cache.ParentNode.RemoveChild($cache) }
                foreach ($reference in $xml.SelectNodes('//c:ser/c:cat/c:strRef', $ns)) {
                    $categoriesWithoutCache = $xml.CreateElement('c', 'multiLvlStrRef', $reference.NamespaceURI)
                    $null = $categoriesWithoutCache.AppendChild($reference.FirstChild.CloneNode($true))
                    $null = $reference.ParentNode.ReplaceChild($categoriesWithoutCache, $reference)
                }
                $entry.Delete()
                $writer = [IO.StreamWriter]::new($zip.CreateEntry('ppt/charts/chart1.xml').Open())
                try { $xml.Save($writer) } finally { $writer.Dispose() }
            } finally { $zip.Dispose() }
        }
        $hash = (Get-FileHash -LiteralPath $source).Hash
        $native = foreach ($mode in 'chart-area-series-fill','chart-area-series-structure') {
            $scope = if ($SeriesOutline) { 'series-outline' } elseif ($DateCategories) { 'date-categories' } else { 'series' }
            $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode $scope
            if ($LASTEXITCODE) { throw "面积图验收失败：$mode" }
            $saved = ($result | ConvertFrom-Json).saved
            try {
                if ($WithoutCache) {
                    $zip = [IO.Compression.ZipFile]::OpenRead($saved)
                    try {
                        $entry = $zip.GetEntry('ppt/charts/chart1.xml')
                        $reader = [IO.StreamReader]::new($entry.Open())
                        try { [xml]$savedChart = $reader.ReadToEnd() } finally { $reader.Dispose() }
                        $ns = [Xml.XmlNamespaceManager]::new($savedChart.NameTable)
                        $ns.AddNamespace('c', 'http://schemas.openxmlformats.org/drawingml/2006/chart')
                        $beforeReferences = $xml.SelectNodes('//c:ser[c:idx/@val="1"]//c:f', $ns).InnerText -join ','
                        $afterReferences = $savedChart.SelectNodes('//c:ser[c:idx/@val="1"]//c:f', $ns).InnerText -join ','
                        if (!$beforeReferences -or $beforeReferences -cne $afterReferences) {
                            throw "保存改变了保留系列的工作簿引用：$mode"
                        }
                    } finally { $zip.Dispose() }
                }
                $reopened = $app.Presentations.Open($saved,-1,0,0)
                try {
                    $chart = $reopened.Slides.Item(1).Shapes.Item(1).Chart
                    $series = $chart.SeriesCollection()
                    $expected = if ($mode -eq 'chart-area-series-fill') {
                        @($firstExpected, $retained)
                    } else {
                        @($retained, @{Name='新增预算'; Colors=@(0x6B3FB4, 0x99AAFF); Values=$budget})
                    }
                    if ($series.Count -ne $expected.Count -or $chart.ChartType -ne $nativeType) {
                        throw "PowerPoint 重开的图表类型或系列数不符：$mode"
                    }
                    if ($DateCategories -and $chart.Axes(1).TickLabels.NumberFormat -cne $categoryFormat) {
                        throw "PowerPoint 重开后日期轴格式改变：$mode"
                    }
                    for ($index=1; $index -le $series.Count; $index++) {
                        $item = $series.Item($index)
                        $target = $expected[$index - 1]
                        $stops = $item.Format.Fill.GradientStops
                        if ($item.Name -cne $target.Name -or ($item.XValues -join ',') -ne $categories -or
                            ($item.Values -join ',') -ne ($target.Values -join ',') -or
                            $stops.Count -ne 2 -or $stops.Item(1).Color.RGB -ne $target.Colors[0] -or
                            $stops.Item(2).Color.RGB -ne $target.Colors[1]) {
                            throw "PowerPoint 重开的名称、数值或渐变不符：$mode，系列 $index"
                        }
                    }
                    if ($SeriesOutline) {
                        $retainedIndex = if ($mode -eq 'chart-area-series-fill') { 2 } else { 1 }
                        $line = $series.Item($retainedIndex).Format.Line
                        if ($line.Visible -ne -1 -or $line.ForeColor.RGB -ne 0xC000DA -or $line.Weight -ne 2) {
                            throw "PowerPoint 重开后保留系列描边不符：$mode"
                        }
                        if ($mode -eq 'chart-area-series-fill') {
                            $edited = $series.Item(1).Format.Line
                            $added = $reopened.Slides.Item(2).Shapes.Item(1).Chart.SeriesCollection(1).Format.Line
                            if ($edited.ForeColor.RGB -ne 0x00802A -or $edited.Weight -ne 3 -or
                                $added.ForeColor.RGB -ne 0x995522 -or $added.Weight -ne 2.5) {
                                throw 'PowerPoint 未读回界面编辑或 CLI 新建的描边'
                            }
                        }
                    }
                    [pscustomobject]@{ mode=$mode; type=$Type; withoutCache=$WithoutCache.IsPresent; dateCategories=$DateCategories.IsPresent; seriesOutline=$SeriesOutline.IsPresent; series=@($expected.Name) }
                } finally { $reopened.Close() }
            } finally { Remove-Item -LiteralPath $saved }
        }
        if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'PowerPoint 源样本被修改' }
        $native | ConvertTo-Json -Depth 3 | Tee-Object -FilePath (Join-Path $dir 'series-verification.json')
    } finally { Remove-Item -LiteralPath $source }
    return
}
try {
    $slide = $deck.Slides.Add(1,12)
    $chart = $slide.Shapes.AddChart($nativeType,64,54,620,380).Chart
    $series = $chart.SeriesCollection()
    while ($series.Count -lt 3) { $series.NewSeries() | Out-Null }
    $names = @('计划','迭代','补充')
    $data = @(@(6,-5,4,3),@(4,3,-2,6),@(-2,2,5,1))
    for ($index=1; $index -le 3; $index++) {
        $item = $series.Item($index)
        $item.Name = $names[$index-1]
        $item.XValues = @('起始','转换','逆转','结束')
        $item.Values = $data[$index-1]
        $item.Format.Fill.ForeColor.RGB = @(0x865523,0x365BC6,0x546C12)[$index-1]
    }
    $chart.HasLegend = $true
    $chart.Legend.Position = -4152
    $deck.SaveAs($source,24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $source).Hash
& $OfficeCli create $oracle | Out-Null
if ($LASTEXITCODE) { throw '无法创建 OfficeCLI 对照文稿' }
& $OfficeCli add $oracle / --type slide | Out-Null
if ($LASTEXITCODE) { throw '无法创建 OfficeCLI 对照页' }
& $OfficeCli add $oracle '/slide[1]' --type chart --prop "chartType=$Type" --prop 'categories=类别 1,类别 2,类别 3' --prop 'series1=系列 1:4,6,13' --prop 'series2=完成:3,-4,7' | Out-Null
if ($LASTEXITCODE) { throw '无法创建 OfficeCLI 面积图' }
& $OfficeCli close $oracle | Out-Null

$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-area'
if ($LASTEXITCODE) { throw '面积图画布验收失败' }
$report = $result | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'PowerPoint 源样本被修改' }
function Read-Area($Chart) {
    $series = $Chart.SeriesCollection()
    [pscustomobject]@{
        Type=[int]$Chart.ChartType
        Categories=@($series.Item(1).XValues)
        Series=@(for ($index=1; $index -le $series.Count; $index++) {
            $item = $series.Item($index)
            [ordered]@{Name=$item.Name; Values=@($item.Values)}
        })
    } | ConvertTo-Json -Depth 8 -Compress
}
$expected = $app.Presentations.Open($oracle,-1,0,0)
try { $expectedData = Read-Area $expected.Slides.Item(1).Shapes.Item(1).Chart } finally { $expected.Close() }
$native = $app.Presentations.Open($report.saved,-1,0,0)
$image = Join-Path (Split-Path -Parent $report.saved) 'PowerPoint 面积图.png'
try {
    $slide = $native.Slides.Item(1)
    $chart = $slide.Shapes.Item(1).Chart
    $slide.Export($image,'PNG',960,540)
    $expectedMin = if ($Type -eq 'areaPercentStacked') { -0.6 } else { -6 }
    $expectedMax = @{area=8;areaStacked=12;areaPercentStacked=1}[$Type]
    $axis = $chart.Axes(2)
    if ($chart.ChartType -ne $nativeType -or $axis.AxisTitle.Text -cne '净值' -or
        $chart.SeriesCollection(3).Format.Fill.ForeColor.RGB -ne 0x546C12 -or
        $chart.Axes(1).AxisBetweenCategories -or
        [math]::Abs($axis.MinimumScale-$expectedMin) -gt 1e-7 -or
        [math]::Abs($axis.MaximumScale-$expectedMax) -gt 1e-7) {
        throw 'PowerPoint 重开后的面积图类型、颜色、坐标轴或值域不正确'
    }
    $added = $native.Slides.Item(2).Shapes.Item(1).Chart
    $actualData = Read-Area $added
    if ($actualData -cne $expectedData) { throw "新建面积图与 OfficeCLI 对照不一致：$actualData / $expectedData" }
} finally { $native.Close() }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$before = [IO.Compression.ZipFile]::OpenRead($source)
$after = [IO.Compression.ZipFile]::OpenRead($report.saved)
try {
    foreach ($entry in $before.Entries | Where-Object FullName -Like 'ppt/embeddings/*') {
        if ($after.GetEntry($entry.FullName).Crc32 -ne $entry.Crc32) { throw '源面积图工作簿发生改写' }
    }
    $added = @($after.Entries | Where-Object { $_.FullName -like 'ppt/embeddings/*.xlsx' -and !$before.GetEntry($_.FullName) })
    if ($added.Count -ne 1) { throw '缺少新建面积图工作簿' }
    $workbook = [IO.Compression.ZipArchive]::new($added[0].Open())
    try {
        $reader = [IO.StreamReader]::new($workbook.GetEntry('xl/worksheets/sheet1.xml').Open())
        try { $cells = [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
        foreach ($expectation in @(@('B4','13'),@('C3','-4'))) {
            $cell = $cells.SelectSingleNode("//*[local-name()='c' and @r='$($expectation[0])']/*[local-name()='v']")
            if (!$cell -or $cell.InnerText -cne $expectation[1]) { throw '新建面积图工作簿与图表缓存不一致' }
        }
    } finally { $workbook.Dispose() }
} finally { $after.Dispose(); $before.Dispose() }
foreach ($mode in @('gap','zero','span')) {
    $sparse = Join-Path $dir "面积图空值-$mode.pptx"
    Copy-Item -LiteralPath $source -Destination $sparse
    $zip = [IO.Compression.ZipFile]::Open($sparse,[IO.Compression.ZipArchiveMode]::Update)
    try {
        $entry = $zip.GetEntry('ppt/charts/chart1.xml')
        $reader = [IO.StreamReader]::new($entry.Open())
        try { $xml = [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
        $point = $xml.SelectSingleNode("(//*[local-name()='ser'])[1]/*[local-name()='val']//*[local-name()='pt' and @idx='1']")
        $point.ParentNode.RemoveChild($point) | Out-Null
        $xml.SelectSingleNode("//*[local-name()='dispBlanksAs']").SetAttribute('val',$mode)
        $entry.Delete()
        $new = $zip.CreateEntry('ppt/charts/chart1.xml')
        $writer = [IO.StreamWriter]::new($new.Open())
        try { $writer.Write($xml.OuterXml) } finally { $writer.Dispose() }
    } finally { $zip.Dispose() }
    node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sparse $dir $edge 'chart-area-blanks'
    if ($LASTEXITCODE) { throw "面积图空值模式 $mode 验收失败" }
}
[pscustomobject]@{ Type=$Type; Saved=$report.saved; Canvas=$report.canvas; PowerPoint=$image; OfficeCli=$oracle } | ConvertTo-Json -Compress
