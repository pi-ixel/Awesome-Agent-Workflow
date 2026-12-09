param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$seed = Join-Path $directory '漏斗图种子.pptx'
$cases = @(
    @{ name = 'styled'; categories = @('Inbound / Équipe', 'Qualified', 'Trial', 'Offer', 'Won');
       values = @(120, 75, 42, 18, 6); styled = $true },
    @{ name = 'mixed'; categories = @('Small', 'Second', 'Third', 'Largest', 'Tail'); values = @(7, 48, 15, 95, 30) },
    @{ name = 'edge'; categories = @('Positive', 'Negative', 'Zero', 'Missing', 'Later'); values = @(120, -30, 0, $null, 18) }
)

. "$PSScriptRoot/verify-chart-reference-helpers.ps1"

function Set-FunnelReferenceStyle([string]$File) {
    # PowerPoint exposes the native part but does not persist these ChartEx styles through classic chart COM.
    $archive = [IO.Compression.ZipFile]::Open($File, [IO.Compression.ZipArchiveMode]::Update)
    try {
        Update-XmlPart $archive (Get-NativeChartExPart $archive) {
            param($document)
            $cx = $document.DocumentElement.NamespaceURI
            $ns = [Xml.XmlNamespaceManager]::new($document.NameTable)
            $ns.AddNamespace('cx', $cx)
            $title = $document.SelectSingleNode('//cx:chart/cx:title', $ns)
            $title.InnerXml = '<cx:tx><cx:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1800"/><a:t>Revenue pipeline</a:t></a:r></a:p></cx:rich></cx:tx>'
            $series = $document.SelectSingleNode('//cx:series', $ns)
            $labels = $series.SelectSingleNode('cx:dataLabels', $ns)
            $fill = $document.CreateElement('cx', 'spPr', $cx)
            $fill.InnerXml = '<a:solidFill xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:srgbClr val="296BA1"/></a:solidFill>'
            [void]$series.InsertBefore($fill, $labels)
            $point = $document.CreateElement('cx', 'dataPt', $cx)
            $point.SetAttribute('idx', '1')
            $point.InnerXml = '<cx:spPr xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex"><a:solidFill xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:srgbClr val="D78F23"/></a:solidFill></cx:spPr>'
            [void]$series.InsertBefore($point, $labels)
        }
    } finally { $archive.Dispose() }
}

$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    [void]$slide.Shapes.AddChart2(-1, 123, 75, 50, 650, 415)
    $deck.SaveAs($seed, 24)
} finally { $deck.Close() }
$cases | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $directory 'funnel-cases.json') -Encoding utf8NoBOM
foreach ($case in $cases) {
    $fixture = Join-Path $directory "$($case.name).pptx"
    Copy-Item -LiteralPath $seed -Destination $fixture
    Set-ChartExReferenceData $fixture $case "FunnelWorkbook"
    if ($case.styled) { Set-FunnelReferenceStyle $fixture }
}

$reports = @(foreach ($case in $cases) {
    $fixture = Join-Path $directory "$($case.name).pptx"
    $report = node "$PSScriptRoot/verify-ui.cjs" $fixture $directory $edge chart-funnel $case.name | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$report.fixture) { throw "漏斗图浏览器回归失败：$($case.name)" }
    if ($case.styled) {
        $app = New-Object -ComObject PowerPoint.Application
        $reopened = $app.Presentations.Open($report.saved, -1, 0, 0)
        try {
            $chart = $reopened.Slides.Item(1).Shapes.Item(1).Chart
            if ($chart.ChartType -ne 123 -or $chart.ChartTitle.Text -cne 'Reviewed pipeline') {
                throw 'PowerPoint 重开后漏斗图类型或标题不符'
            }
        } finally { $reopened.Close() }
    }
    $report
})
@{ cases = $reports; powerPointReopened = $true } | ConvertTo-Json -Depth 6 -Compress
