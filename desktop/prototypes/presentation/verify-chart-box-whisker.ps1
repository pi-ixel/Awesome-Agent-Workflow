param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/verify-chart-reference-helpers.ps1"
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$edge = Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Microsoft/Edge/Application/msedge.exe'
$seed = Join-Path $directory 'box-seed.pptx'
$a = 'http://schemas.openxmlformats.org/drawingml/2006/main'
$r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
$groups = @('North') * 8 + @('South') * 7 + @('Single') * 2
$control = @(-25,-3,-1,2,3,5,40,$null, -9,-7,-6,-2,5,9,17, 4,4)
$treatment = @($null,-12,-2,1,4,8,12,65, -3,0,0,2,4,6,46, $null,8)
$repeated = @('North') * 3 + @('South') * 5 + @('North') * 6 + @('Single') * 3
$independent = @('First') * 3 + @('Second') * 5 + @('Third') * 6 + @('Fourth') * 3

function New-BoxSeries([string]$Name, $Values, [hashtable]$Overrides = @{}) {
    $series = @{name=$Name;values=$Values;quartileMethod='exclusive';nonoutliers=$false
        outliers=$true;meanMarker=$true;meanLine=$false}
    foreach ($key in $Overrides.Keys) { $series[$key] = $Overrides[$key] }
    $series
}

$plain = @((New-BoxSeries 'Control' $control), (New-BoxSeries 'Treatment' $treatment))
$cases = @(
    @{name='grouped-exclusive'; categories=$groups; series=$plain},
    @{name='grouped-inclusive'; categories=$groups; series=@(
          (New-BoxSeries 'Control' $control @{quartileMethod='inclusive';meanLine=$true;nonoutliers=$true;color='366B99'}),
          (New-BoxSeries 'Treatment' $treatment @{quartileMethod='inclusive';meanLine=$true;nonoutliers=$true;color='B754A7'}))},
    @{name='grouped-mixed'; categories=$groups; series=@(
          (New-BoxSeries 'Control' $control @{meanMarker=$false;nonoutliers=$true;outliers=$false}),
          (New-BoxSeries 'Treatment' $treatment @{quartileMethod='inclusive';meanLine=$true}))},
    @{name='implicit-single'; series=@((New-BoxSeries 'Control' @(-25,-3,-1,2,3,5,40,$null) @{nonoutliers=$true}))},
    @{name='repeated-groups'; categories=$repeated; series=$plain},
    @{name='independent-extra'; categories=$groups; edit=$true; series=@(
          (New-BoxSeries 'Control' $control),
          (New-BoxSeries 'Treatment' $treatment @{categories=$independent}))}
)

Invoke-ChartReferencePowerPoint {
    param($app)
    $deck = $app.Presentations.Add(-1)
    try {
        $deck.PageSetup.SlideWidth = 960
        $deck.PageSetup.SlideHeight = 540
        $slide = $deck.Slides.Add(1, 12)
        [void]$slide.Shapes.AddChart2(-1, 121, 72, 45, 840, 465)
        $deck.SaveAs($seed, 24)
    } finally { $deck.Close() }
}

function Add-BoxDimension($Document, $Record, [string]$Namespace, [string]$Type, [char]$Column, $Values) {
    $numeric = $Type -eq 'val'
    $dimension = $Document.CreateElement('cx', $(if ($numeric) { 'numDim' } else { 'strDim' }), $Namespace)
    $dimension.SetAttribute('type', $Type)
    $formula = $Document.CreateElement('cx', 'f', $Namespace)
    $formula.InnerText = 'Sheet1!{0}{1}{0}2:{0}{1}{0}{2}' -f '$', $Column, ($Values.Count + 1)
    [void]$dimension.AppendChild($formula)
    $level = $Document.CreateElement('cx', 'lvl', $Namespace)
    $level.SetAttribute('ptCount', [string]$Values.Count)
    if ($numeric) { $level.SetAttribute('formatCode', 'General') }
    for ($index = 0; $index -lt $Values.Count; $index++) {
        if ($null -eq $Values[$index]) { continue }
        $point = $Document.CreateElement('cx', 'pt', $Namespace)
        $point.SetAttribute('idx', [string]$index)
        $point.InnerText = [string]$Values[$index]
        [void]$level.AppendChild($point)
    }
    [void]$dimension.AppendChild($level)
    [void]$Record.AppendChild($dimension)
}

function Set-BoxReference([string]$File, $Case) {
    $columns = [Collections.Generic.List[object]]::new()
    if ($Case.categories) { $columns.Add(@{name='Group';values=$Case.categories}) }
    $sources = @(foreach ($series in $Case.series) {
        $groupColumn = if ($series.categories) {
            $column = [char](65 + $columns.Count)
            $columns.Add(@{name="$($series.name) group";values=$series.categories})
            $column
        } elseif ($Case.categories) { [char]'A' }
        $valueColumn = [char](65 + $columns.Count)
        $columns.Add(@{name=$series.name;values=$series.values})
        @{series=$series;groups=($series.categories ?? $Case.categories);groupColumn=$groupColumn;valueColumn=$valueColumn}
    })
    $archive = [IO.Compression.ZipFile]::Open($File, [IO.Compression.ZipArchiveMode]::Update)
    try {
        $chartPart = Get-NativeChartExPart $archive
        Update-XmlPart $archive $chartPart {
            param($document)
            $cx = $document.DocumentElement.NamespaceURI
            $ns = [Xml.XmlNamespaceManager]::new($document.NameTable)
            $ns.AddNamespace('cx', $cx)
            $data = $document.SelectSingleNode('//cx:chartData', $ns)
            $data.RemoveAll()
            $external = $document.CreateElement('cx', 'externalData', $cx)
            [void]$external.SetAttribute('id', $r, 'rIdWorkbook')
            [void]$data.AppendChild($external)
            $region = $document.SelectSingleNode('//cx:plotAreaRegion', $ns)
            $seeds = @($region.SelectNodes('cx:series', $ns))
            foreach ($item in $seeds) { [void]$region.RemoveChild($item) }
            for ($index = 0; $index -lt $sources.Count; $index++) {
                $source = $sources[$index]
                $series = $source.series
                $record = $document.CreateElement('cx', 'data', $cx)
                $record.SetAttribute('id', [string]$index)
                if ($source.groups) { Add-BoxDimension $document $record $cx 'cat' $source.groupColumn $source.groups }
                Add-BoxDimension $document $record $cx 'val' $source.valueColumn $series.values
                [void]$data.AppendChild($record)
                $item = $seeds[$index]
                $name = $document.CreateElement('cx', 'tx', $cx)
                $name.InnerXml = ('<cx:txData xmlns:cx="{0}"><cx:f>Sheet1!{1}{2}{1}1</cx:f><cx:v>{3}</cx:v></cx:txData>' -f
                    $cx, '$', $source.valueColumn, [Security.SecurityElement]::Escape($series.name))
                [void]$item.PrependChild($name)
                if ($series.color) {
                    $fill = $document.CreateElement('cx', 'spPr', $cx)
                    $fill.InnerXml = "<a:solidFill xmlns:a='$a'><a:srgbClr val='$($series.color)'/></a:solidFill>"
                    [void]$item.InsertAfter($fill, $name)
                }
                $visibility = $item.SelectSingleNode('cx:layoutPr/cx:visibility', $ns)
                foreach ($key in @('meanLine','meanMarker','nonoutliers','outliers')) {
                    $visibility.SetAttribute($key, [string][int][bool]$series[$key])
                }
                $item.SelectSingleNode('cx:layoutPr/cx:statistics', $ns).SetAttribute('quartileMethod', $series.quartileMethod)
                [void]$region.AppendChild($item)
            }
            $title = $document.SelectSingleNode('//cx:chart/cx:title', $ns)
            $title.InnerXml = "<cx:tx><cx:rich xmlns:a='$a'><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz='1800'/><a:t>Distribution Profile</a:t></a:r></a:p></cx:rich></cx:tx>"
        }
        $rows = @(for ($index = 0; $index -lt $Case.series[0].values.Count; $index++) {
            $row = [object[]]::new($columns.Count)
            for ($column = 0; $column -lt $columns.Count; $column++) { $row[$column] = $columns[$column].values[$index] }
            ,$row
        })
        Add-ChartReferenceWorkbook $archive $chartPart 'BoxWorkbook' @($columns | ForEach-Object { $_.name }) $rows
    } finally { $archive.Dispose() }
}

function Confirm-BoxReference([string]$File, $Case, [string]$Image, [bool]$Edited = $false) {
    Invoke-ChartReferencePowerPoint {
        param($app)
        $deck = $app.Presentations.Open($File, -1, 0, 0)
        try {
            $slide = $deck.Slides.Item(1)
            $chart = $slide.Shapes.Item(1).Chart
            $title = if ($Edited) { 'Reviewed distribution' } else { 'Distribution Profile' }
            if ($chart.ChartType -ne 121 -or $chart.ChartTitle.Text -cne $title -or
                $chart.SeriesCollection().Count -ne $Case.series.Count) {
                throw "PowerPoint 重开后箱线图类型、标题或数据组不符：$File"
            }
            for ($index = 0; $index -lt $Case.series.Count; $index++) {
                $series = $chart.SeriesCollection($index + 1)
                $expected = if ($Edited -and $index -eq 1) { $true } else { $Case.series[$index].quartileMethod -eq 'inclusive' }
                if ($series.Name -cne $Case.series[$index].name -or $series.QuartileCalculationInclusiveMedian -ne $expected) {
                    throw "PowerPoint 重开后箱线图四分位数算法不符：$File"
                }
            }
            if ($Image) { $slide.Export($Image, 'PNG', 1280, 720) }
            if ($Edited) {
                $chart.ChartData.Activate()
                $book = $chart.ChartData.Workbook
                if (!$book) { throw "PowerPoint 未打开嵌入工作簿：$File" }
                try {
                    $worksheet = $book.Worksheets.Item(1)
                    if ($worksheet.Range('D3').Value2 -ne -9 -or $worksheet.Range('B3').Value2 -ne -3 -or
                        $worksheet.Range('C3').Value2 -cne 'First') {
                        throw "PowerPoint 重开后工作簿观测值或分组不符：$File"
                    }
                } finally { $book.Close($false) }
            }
        } finally { $deck.Close() }
    }
}

$cases | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $directory 'box-cases.json') -Encoding utf8NoBOM
foreach ($case in $cases) {
    $file = Join-Path $directory "$($case.name).pptx"
    Copy-Item -LiteralPath $seed -Destination $file
    Set-BoxReference $file $case
    Confirm-BoxReference $file $case (Join-Path $directory "$($case.name).png")
}
$reports = @(foreach ($case in $cases) {
    $file = Join-Path $directory "$($case.name).pptx"
    for ($attempt = 0; $attempt -lt 2; $attempt++) {
        $output = @(node "$PSScriptRoot/verify-ui.cjs" $file $directory $edge chart-box-whisker $case.name 2>&1)
        if ($LASTEXITCODE -eq 0) { break }
        if ($attempt -or ($output -join [Environment]::NewLine) -notmatch 'net::ERR_UNSAFE_PORT') {
            throw "箱线图浏览器回归失败：$($case.name)$([Environment]::NewLine)$($output -join [Environment]::NewLine)"
        }
    }
    $report = $output | ConvertFrom-Json
    if (!$report.fixture) { throw "箱线图浏览器回归缺少结果：$($case.name)" }
    if ($report.saved) { Confirm-BoxReference $report.saved $case '' $true }
    $report
})
@{cases=$reports;powerPointReopened=$true} | ConvertTo-Json -Depth 7 -Compress
