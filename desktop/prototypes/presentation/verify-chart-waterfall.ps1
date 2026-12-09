param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$OfficeCliFixture
)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/verify-chart-reference-helpers.ps1"
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$edge = Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Microsoft/Edge/Application/msedge.exe'
$native = Join-Path $directory 'native-seed.pptx'
$a = 'http://schemas.openxmlformats.org/drawingml/2006/main'
$c = 'http://schemas.openxmlformats.org/drawingml/2006/chart'
$cases = @(
    @{ name = 'signed'; encoding = 'chartEx'; totals = @(0, 7); connectors = $true
       categories = @('Beginning', 'Drop', 'Recover', 'Flat', 'Missing', 'Rebound', 'Loss', 'Ending')
       values = @(25, -60, 15, 0, $null, 30, -5, 10) },
    @{ name = 'styled'; encoding = 'chartEx'; totals = @(0, 4, 7); connectors = $false; styled = $true
       categories = @('Opening', 'Gain', 'Cost / Équipe', 'Recovery', 'Checkpoint', 'Lower', 'Lift', 'Closing')
       values = @(15, 34, -68, 6, -12, -19, 49, 22) },
    @{ name = 'plain'; encoding = 'chartEx'; totals = @(); connectors = $true
       categories = @('Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo', 'Foxtrot', 'Golf', 'Hotel')
       values = @(-20, -15, 30, -27, 45, 0, -11, 8) },
    @{ name = 'officecli-compatible'; encoding = 'stacked'; totals = @(5); connectors = $false
       categories = @('Start', 'Q1', 'Q2', 'Q3', 'Q4', 'End')
       values = @(100, 30, -15, 40, -10, 145)
       intervals = @(@(0, 100), @(100, 130), @(130, 115), @(115, 155), @(155, 145), @(0, 145))
       series = @(@(0, 100, 115, 115, 145, 0), @(100, 30, 0, 40, 0, 145), @(0, 0, 15, 0, 10, 0)) }
)
if ($OfficeCliFixture) {
    $upstream = $cases[-1].Clone()
    $upstream.name = 'officecli-upstream'
    $cases += $upstream
}

function New-WaterfallSeed([string]$File) {
    Invoke-ChartReferencePowerPoint {
        param($app)
        $deck = $app.Presentations.Add(-1)
        try {
            $deck.PageSetup.SlideWidth = 960
            $deck.PageSetup.SlideHeight = 540
            $slide = $deck.Slides.Add(1, 12)
            [void]$slide.Shapes.AddChart2(-1, 119, 75, 50, 840, 470)
            $deck.SaveAs($File, 24)
        } finally { $deck.Close() }
    }
}

function Set-WaterfallReference([string]$File, $Case) {
    Set-ChartExReferenceData $File $Case 'WaterfallWorkbook'
    $zip = [IO.Compression.ZipFile]::Open($File, [IO.Compression.ZipArchiveMode]::Update)
    try {
        Update-XmlPart $zip (Get-NativeChartExPart $zip) {
            param($xml)
            $cx = $xml.DocumentElement.NamespaceURI
            $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
            $ns.AddNamespace('cx', $cx)
            $series = $xml.SelectSingleNode('//cx:series', $ns)
            $labels = $series.SelectSingleNode('cx:dataLabels', $ns)
            $labels.SetAttribute('pos', 'outEnd')
            $layout = $series.SelectSingleNode('cx:layoutPr', $ns)
            $visible = [int][bool]$Case.connectors
            $indices = ($Case.totals | ForEach-Object { '<cx:idx val="{0}"/>' -f $_ }) -join ''
            $layout.InnerXml = '<cx:visibility connectorLines="{0}"/>' -f $visible
            if ($indices) { $layout.InnerXml += "<cx:subtotals>$indices</cx:subtotals>" }
            if ($Case.styled) {
                $point = $xml.CreateElement('cx', 'dataPt', $cx)
                $point.SetAttribute('idx', '1')
                $point.InnerXml = "<cx:spPr xmlns:cx='$cx'><a:solidFill xmlns:a='$a'><a:srgbClr val='993311'/></a:solidFill></cx:spPr>"
                [void]$series.InsertBefore($point, $labels)
            }
        }
        if ($Case.styled) {
            $colors = @($zip.Entries | Where-Object FullName -Match '^ppt/charts/colors\d+\.xml$')
            if ($colors.Count -ne 1) { throw '本机瀑布图应有一个图表配色部件' }
            Update-XmlPart $zip $colors[0].FullName {
                param($xml)
                $palette = @('228B22', 'C04040', '344488')
                $swatches = @($xml.DocumentElement.ChildNodes | Where-Object NamespaceURI -eq $a)
                for ($idx = 0; $idx -lt $palette.Count; $idx++) {
                    $solid = $xml.CreateElement('a', 'srgbClr', $a)
                    $solid.SetAttribute('val', $palette[$idx])
                    [void]$xml.DocumentElement.ReplaceChild($solid, $swatches[$idx])
                }
            }
        }
    } finally { $zip.Dispose() }
}

function Set-ClassicWaterfallReference([string]$File, $Case) {
    # Reproduce the literal stacked-series representation emitted by OfficeCLI's waterfall builder.
    $zip = [IO.Compression.ZipFile]::Open($File, [IO.Compression.ZipArchiveMode]::Update)
    try {
        $parts = @($zip.Entries | Where-Object FullName -Match '^ppt/charts/(chartEx\d+\.xml|style\d+\.xml|colors\d+\.xml|_rels/chartEx\d+\.xml\.rels)$')
        $partNames = @($parts | ForEach-Object { '/' + $_.FullName })
        foreach ($part in $parts) { $part.Delete() }
        Update-XmlPart $zip '[Content_Types].xml' {
            param($xml)
            foreach ($entry in @($xml.DocumentElement.ChildNodes | Where-Object PartName -In $partNames)) {
                [void]$xml.DocumentElement.RemoveChild($entry)
            }
            $entry = $xml.CreateElement('Override', $xml.DocumentElement.NamespaceURI)
            $entry.SetAttribute('PartName', '/ppt/charts/chart1.xml')
            $entry.SetAttribute('ContentType', 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml')
            [void]$xml.DocumentElement.AppendChild($entry)
        }
        Update-XmlPart $zip 'ppt/slides/_rels/slide1.xml.rels' {
            param($xml)
            $rel = $xml.DocumentElement.ChildNodes | Where-Object Type -Match '/chartEx$'
            $rel.SetAttribute('Type', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart')
            $rel.SetAttribute('Target', '../charts/chart1.xml')
        }
        Update-XmlPart $zip 'ppt/slides/slide1.xml' {
            param($xml)
            $alternate = $xml.SelectSingleNode('//*[local-name()="AlternateContent"]')
            $frame = $alternate.SelectSingleNode('.//*[local-name()="graphicFrame"]')
            $payload = $frame.SelectSingleNode('.//*[local-name()="graphicData"]')
            $relationshipId = $payload.FirstChild.GetAttribute('id', 'http://schemas.openxmlformats.org/officeDocument/2006/relationships')
            $payload.SetAttribute('uri', $c)
            $payload.InnerXml = "<c:chart xmlns:c='$c' r:id='$relationshipId'/>"
            [void]$alternate.ParentNode.ReplaceChild($frame, $alternate)
        }
        $names = @('Base', 'Increase', 'Decrease')
        $fills = @('<a:noFill/><a:ln><a:noFill/></a:ln>', '<a:solidFill><a:srgbClr val="4472C4"/></a:solidFill>',
            '<a:solidFill><a:srgbClr val="FF0000"/></a:solidFill>')
        $categories = $(for ($idx = 0; $idx -lt $Case.categories.Count; $idx++) {
            '<c:pt idx="{0}"><c:v>{1}</c:v></c:pt>' -f $idx, $Case.categories[$idx]
        }) -join ''
        $series = $(for ($number = 0; $number -lt $names.Count; $number++) {
            $values = $(for ($idx = 0; $idx -lt $Case.categories.Count; $idx++) {
                '<c:pt idx="{0}"><c:v>{1}</c:v></c:pt>' -f $idx, $Case.series[$number][$idx]
            }) -join ''
            $total = if ($number -eq 1) {
                '<c:dPt><c:idx val="5"/><c:spPr><a:solidFill><a:srgbClr val="2E75B6"/></a:solidFill></c:spPr></c:dPt>'
            } else { '' }
            ('<c:ser><c:idx val="{0}"/><c:order val="{0}"/><c:tx><c:v>{1}</c:v></c:tx>' +
             '<c:spPr>{2}</c:spPr>{3}<c:cat><c:strLit><c:ptCount val="6"/>{4}</c:strLit></c:cat>' +
             '<c:val><c:numLit><c:formatCode>General</c:formatCode><c:ptCount val="6"/>{5}</c:numLit></c:val></c:ser>') -f
                $number, $names[$number], $fills[$number], $total, $categories, $values
        }) -join ''
        $writer = [IO.StreamWriter]::new($zip.CreateEntry('ppt/charts/chart1.xml').Open(), [Text.UTF8Encoding]::new($false))
        try {
            $writer.Write(@"
<c:chartSpace xmlns:c="$c" xmlns:a="$a"><c:chart><c:plotArea><c:layout/><c:barChart><c:barDir val="col"/><c:grouping val="stacked"/>$series<c:gapWidth val="80"/><c:overlap val="100"/><c:axId val="1"/><c:axId val="2"/></c:barChart>
<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="b"/><c:crossAx val="2"/><c:crosses val="autoZero"/></c:catAx>
<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:axPos val="l"/><c:majorGridlines/><c:crossAx val="1"/><c:crosses val="autoZero"/></c:valAx>
</c:plotArea><c:legend><c:legendPos val="b"/><c:legendEntry><c:idx val="0"/><c:delete val="1"/></c:legendEntry></c:legend><c:plotVisOnly val="1"/></c:chart></c:chartSpace>
"@)
        } finally { $writer.Dispose() }
    } finally { $zip.Dispose() }
}

function Confirm-PowerPointWaterfall([string]$File, [int]$Type, [string]$Title = '') {
    Invoke-ChartReferencePowerPoint {
        param($app)
        $deck = $app.Presentations.Open($File, -1, 0, 0)
        try {
            $shapes = $deck.Slides.Item(1).Shapes
            $chart = $(for ($idx = 1; $idx -le $shapes.Count; $idx++) {
                $shape = $shapes.Item($idx)
                if ($shape.HasChart -eq -1) { $shape.Chart; break }
            })
            if (!$chart -or $chart.ChartType -ne $Type -or ($Title -and $chart.ChartTitle.Text -cne $Title)) {
                throw "PowerPoint 重开后瀑布图类型或标题不符：$File"
            }
        } finally { $deck.Close() }
    }
}

New-WaterfallSeed $native
$cases | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath (Join-Path $directory 'waterfall-cases.json') -Encoding utf8NoBOM
foreach ($case in $cases) {
    $file = Join-Path $directory "$($case.name).pptx"
    if ($case.name -eq 'officecli-upstream') {
        Copy-Item -LiteralPath $OfficeCliFixture -Destination $file
    } elseif ($case.encoding -eq 'stacked') {
        Copy-Item -LiteralPath $native -Destination $file
        Set-ClassicWaterfallReference $file $case
    } else {
        Copy-Item -LiteralPath $native -Destination $file
        Set-WaterfallReference $file $case
    }
    Confirm-PowerPointWaterfall $file $(if ($case.encoding -eq 'stacked') { 52 } else { 119 })
}

$reports = @(foreach ($case in $cases) {
    $file = Join-Path $directory "$($case.name).pptx"
    $report = node "$PSScriptRoot/verify-ui.cjs" $file $directory $edge chart-waterfall $case.name | ConvertFrom-Json
    if ($LASTEXITCODE -ne 0 -or !$report.fixture) { throw "瀑布图浏览器回归失败：$($case.name)" }
    if ($report.saved) {
        Confirm-PowerPointWaterfall $report.saved $(if ($case.encoding -eq 'stacked') { 52 } else { 119 }) 'Reviewed waterfall'
    }
    $report
})
@{ cases = $reports; powerPointReopened = $true } | ConvertTo-Json -Depth 6 -Compress
