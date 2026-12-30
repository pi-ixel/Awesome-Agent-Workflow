param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/verify-chart-reference-helpers.ps1"
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$edge = Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Microsoft/Edge/Application/msedge.exe'
$a = 'http://schemas.openxmlformats.org/drawingml/2006/main'
$r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
$observations = @(-12,-10,-9,-5,-1,0,0,1,4,5,9,10,10,11,14,15,16,20,21,25,40,$null)
$categories = @('Beta','Alpha','Beta','Gamma','Alpha','Other','Zero','Neg','Missing','Delta')
$weights = @(8,7,3,5,2,4,0,-3,$null,5)
$bounded = @($null,-5,0,5,10,15,$null)
$counted = @($null,-5,5,15,$null)
$cases = @(
    @{name='histogram-width-right';kind='histogram';mode='width';amount=5;closed='r';underflow=-5;overflow=15
      values=$observations;bounds=$bounded;counts=@(4,3,3,3,3,5);edit=$true},
    @{name='histogram-width-left';kind='histogram';mode='width';amount=5;closed='l';underflow=-5;overflow=15
      values=$observations;bounds=$bounded;counts=@(3,2,4,2,4,6)},
    @{name='histogram-count';kind='histogram';mode='count';amount=4;closed='r';underflow=-5;overflow=15
      values=$observations;bounds=$counted;counts=@(4,6,6,5)},
    @{name='histogram-width-auto-ends';kind='histogram';mode='width';amount=5;closed='r'
      values=$observations;bounds=@(-12,-7,-2,3,8,13,18,23,28,33,38,43);counts=@(3,1,4,2,4,3,2,1,0,0,1)},
    @{name='pareto-count';kind='pareto';mode='count';amount=4;closed='r';underflow=-5;overflow=15
      values=$observations;bounds=$counted;order=@(1,2,3,0);counts=@(6,6,5,4)},
    @{name='pareto-category';kind='pareto';mode='categories';categories=$categories;values=$weights
      labels=@('Beta','Alpha','Gamma','Delta','Other');counts=@(11,9,5,5,4)},
    @{name='pareto-category-painted';kind='pareto';mode='categories';categories=$categories;values=$weights
      labels=@('Beta','Alpha','Gamma','Delta','Other');counts=@(11,9,5,5,4);paint=$true;edit=$true}
)

function New-StatisticalSeed([int]$Type, [string]$File) {
    Invoke-ChartReferencePowerPoint {
        param($app)
        $deck = $app.Presentations.Add(-1)
        try {
            $deck.PageSetup.SlideWidth = 960
            $deck.PageSetup.SlideHeight = 540
            $slide = $deck.Slides.Add(1, 12)
            [void]$slide.Shapes.AddChart2(-1, $Type, 72, 45, 840, 465)
            $deck.SaveAs($File, 24)
        } finally { $deck.Close() }
    }
}

function Set-StatisticalReference([string]$File, $Case) {
    $archive = [IO.Compression.ZipFile]::Open($File, [IO.Compression.ZipArchiveMode]::Update)
    $count = $Case.values.Count
    $hasCategories = !!$Case.categories
    $sizeColumn = if ($hasCategories) { 'B' } else { 'A' }
    $dimensions = @(@{ name='numDim'; type='val'; column=$sizeColumn; values=$Case.values })
    if ($hasCategories) {
        $dimensions = @(@{ name='strDim'; type='cat'; column='A'; values=$Case.categories }) + $dimensions
    }
    try {
        $chartPart = Get-NativeChartExPart $archive
        Update-XmlPart $archive $chartPart {
            param($document)
            $cx = $document.DocumentElement.NamespaceURI
            $ns = [Xml.XmlNamespaceManager]::new($document.NameTable)
            $ns.AddNamespace('cx', $cx)
            $data = $document.SelectSingleNode('//cx:chartData', $ns)
            $external = $document.CreateElement('cx', 'externalData', $cx)
            [void]$external.SetAttribute('id', $r, 'rIdWorkbook')
            [void]$data.PrependChild($external)
            $record = $data.SelectSingleNode('cx:data', $ns)
            $record.RemoveAll()
            $record.SetAttribute('id', '0')
            foreach ($dimension in $dimensions) {
                $node = $document.CreateElement('cx', $dimension.name, $cx)
                $node.SetAttribute('type', $dimension.type)
                $formula = $document.CreateElement('cx', 'f', $cx)
                $formula.InnerText = 'Sheet1!{0}{1}{0}2:{0}{1}{0}{2}' -f '$', $dimension.column, ($count + 1)
                [void]$node.AppendChild($formula)
                $level = $document.CreateElement('cx', 'lvl', $cx)
                $level.SetAttribute('ptCount', [string]$count)
                if ($dimension.type -eq 'val') { $level.SetAttribute('formatCode', 'General') }
                for ($index = 0; $index -lt $count; $index++) {
                    $value = $dimension.values[$index]
                    if ($null -eq $value) { continue }
                    $point = $document.CreateElement('cx', 'pt', $cx)
                    $point.SetAttribute('idx', [string]$index)
                    $point.InnerText = [string]$value
                    [void]$level.AppendChild($point)
                }
                [void]$node.AppendChild($level)
                [void]$record.AppendChild($node)
            }
            $primary = $document.SelectSingleNode('//cx:series[@layoutId="clusteredColumn"]', $ns)
            $seriesName = $document.CreateElement('cx', 'tx', $cx)
            $seriesName.InnerXml = ('<cx:txData xmlns:cx="{0}"><cx:f>Sheet1!{1}{2}{1}1</cx:f><cx:v>Observation</cx:v></cx:txData>' -f $cx, '$', $sizeColumn)
            [void]$primary.PrependChild($seriesName)
            $title = $document.SelectSingleNode('//cx:chart/cx:title', $ns)
            $title.InnerXml = "<cx:tx><cx:rich xmlns:a='$a'><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz='1800'/><a:t>Statistical View</a:t></a:r></a:p></cx:rich></cx:tx>"
            $layout = $primary.SelectSingleNode('cx:layoutPr', $ns)
            if ($hasCategories) {
                $layout.InnerXml = '<cx:aggregation/>'
            } else {
                $layout.InnerXml = '<cx:binning/>'
                $binning = $layout.FirstChild
                $binning.SetAttribute('intervalClosed', $Case.closed)
                foreach ($limit in @('underflow', 'overflow')) {
                    if ($Case.ContainsKey($limit)) { $binning.SetAttribute($limit, [string]$Case[$limit]) }
                }
                # PowerPoint 118/122 require val attributes on these children.
                $bin = $document.CreateElement('cx', $(if ($Case.mode -eq 'count') { 'binCount' } else { 'binSize' }), $cx)
                $bin.SetAttribute('val', [string]$Case.amount)
                [void]$binning.AppendChild($bin)
            }
            if ($Case.paint) {
                $fill = $document.CreateElement('cx', 'spPr', $cx)
                $fill.InnerXml = "<a:solidFill xmlns:a='$a'><a:srgbClr val='366B99'/></a:solidFill>"
                [void]$primary.InsertAfter($fill, $seriesName)
                $companion = $document.SelectSingleNode('//cx:series[@layoutId="paretoLine"]', $ns)
                $stroke = $document.CreateElement('cx', 'spPr', $cx)
                $stroke.InnerXml = "<a:ln xmlns:a='$a' w='31750'><a:solidFill><a:srgbClr val='B754A7'/></a:solidFill><a:prstDash val='dash'/></a:ln>"
                [void]$companion.PrependChild($stroke)
            }
        }
        $headers = if ($hasCategories) { @('Category', 'Observation') } else { @('Observation') }
        $rows = @(for ($index = 0; $index -lt $count; $index++) {
            if ($hasCategories) { ,@($Case.categories[$index], $Case.values[$index]) }
            else { ,@($Case.values[$index]) }
        })
        Add-ChartReferenceWorkbook $archive $chartPart 'ObservationWorkbook' @($headers) $rows
    } finally { $archive.Dispose() }
}

function Confirm-StatisticalReference([string]$File, $Case, [string]$Image, [bool]$Edited = $false) {
    Invoke-ChartReferencePowerPoint {
        param($app)
        $deck = $app.Presentations.Open($File, -1, 0, 0)
        try {
            $slide = $deck.Slides.Item(1)
            $chart = $slide.Shapes.Item(1).Chart
            $type = if ($Case.kind -eq 'histogram') { 118 } else { 122 }
            $title = if ($Edited) { 'Reviewed statistics' } else { 'Statistical View' }
            if ($chart.ChartType -ne $type -or $chart.ChartTitle.Text -cne $title) {
                throw "PowerPoint 重开后统计图类型或标题不符：$File"
            }
            if ($Image) { $slide.Export($Image, 'PNG', 1280, 720) }
            if ($Edited) {
                $chart.ChartData.Activate()
                $book = $chart.ChartData.Workbook
                if (!$book) { throw "PowerPoint 未打开嵌入工作簿：$File" }
                try {
                    $cell = if ($Case.kind -eq 'histogram') { 'A13' } else { 'B3' }
                    $expected = if ($Case.kind -eq 'histogram') { 2 } else { 12 }
                    $actual = $book.Worksheets.Item(1).Range($cell).Value2
                    if ($actual -ne $expected) { throw "PowerPoint 重开后 $cell 值不符：$actual" }
                } finally { $book.Close($false) }
            }
        } finally { $deck.Close() }
    }
}

$seeds = @{}
foreach ($kind in @('histogram', 'pareto')) {
    $seed = Join-Path $directory "$kind-seed.pptx"
    New-StatisticalSeed $(if ($kind -eq 'histogram') {118} else {122}) $seed
    $seeds[$kind] = $seed
}
$cases | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath (Join-Path $directory 'statistical-cases.json') -Encoding utf8NoBOM
foreach ($case in $cases) {
    $file = Join-Path $directory "$($case.name).pptx"
    Copy-Item -LiteralPath $seeds[$case.kind] -Destination $file
    Set-StatisticalReference $file $case
    Confirm-StatisticalReference $file $case (Join-Path $directory "$($case.name).png")
}
$reports = @(foreach ($case in $cases) {
    $file = Join-Path $directory "$($case.name).pptx"
    for ($attempt = 0; $attempt -lt 2; $attempt++) {
        $output = @(node "$PSScriptRoot/verify-ui.cjs" $file $directory $edge chart-statistical $case.name 2>&1)
        if ($LASTEXITCODE -eq 0) { break }
        if ($attempt -or ($output -join [Environment]::NewLine) -notmatch 'net::ERR_UNSAFE_PORT') {
            throw "统计图浏览器回归失败：$($case.name)$([Environment]::NewLine)$($output -join [Environment]::NewLine)"
        }
    }
    $report = $output | ConvertFrom-Json
    if (!$report.fixture) { throw "统计图浏览器回归缺少结果：$($case.name)" }
    if ($report.saved) { Confirm-StatisticalReference $report.saved $case '' $true }
    $report
})
@{cases=$reports; powerPointReopened=$true} | ConvertTo-Json -Depth 7 -Compress
