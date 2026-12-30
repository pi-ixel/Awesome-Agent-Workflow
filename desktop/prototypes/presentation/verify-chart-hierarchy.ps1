param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
. "$PSScriptRoot/verify-chart-reference-helpers.ps1"
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$edge = Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Microsoft/Edge/Application/msedge.exe'
$a = 'http://schemas.openxmlformats.org/drawingml/2006/main'
$r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
$flat = @(@('Direct',55), @('Retail',25), @('Partner',15), @('Other',5))
$nested = @(
    @('North','Common','Shared',56), @('North','Common','Shared',24),
    @('North','Other','Shared',18), @('North','Other','Beta',10),
    @('South','Common','Shared',28), @('South','Common','Growth',12),
    @('South','Other','Only',8), @('South','Other','Gamma',4)
)
$gaps = @(
    @('North','Common','Positive',40), @('North','Common','Zero',0),
    @('North','Other','Negative',-11), @('North','Other','Missing value',$null),
    @('South','Common','Positive',20), @('South','Common','',10),
    @('South','','',8), @('South','Other','Tail',4)
)
$ragged = @(
    @('North','Common',$null,31), @('North','Common','Descendant',23),
    @('North','New Short',$null,8), @('North',$null,'Interior gap',14),
    @('Lonely',$null,$null,15), @('South',$null,$null,19),
    @('South','Middle','Growth',10), @('Tail branch','Other','Full',5)
)
$cases = @(foreach ($kind in @('treemap', 'sunburst')) {
    @{ name = "$kind-flat"; kind = $kind; rows = $flat; leaves = @(0,1,2,3); leafIndices = @(0,1,2,3) }
    @{ name = "$kind-styled"; kind = $kind; rows = $nested; leaves = @(0,1,2,3,4,5,6,7);
       leafIndices = @(2,3,5,6,9,10,12,13); styled = $true }
    @{ name = "$kind-edge"; kind = $kind; rows = $gaps; leaves = @(0,4,7); leafIndices = @(2,9,11);
       paths = @(@('North','Common','Positive'),@('North','Common','Zero'),@('North','Other','Negative'),
                 @('North','Other','Missing value'),@('South','Common','Positive'),@('South','Common'),@('South'),
                 @('South','Other','Tail')) }
    @{ name = "$kind-ragged"; kind = $kind; rows = $ragged; leaves = @(1,3,4,6,7); leafIndices = @(2,4,5,8,11);
       paths = @(@('North','Common'),@('North','Common','Descendant'),@('North','New Short'),
                 @('North','New Short','Interior gap'),@('Lonely'),@('South'),@('South','Middle','Growth'),
                 @('Tail branch','Other','Full')) }
})

function New-HierarchySeed([int]$Type, [string]$File) {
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

function Set-HierarchyReference([string]$File, $Case) {
    $archive = [IO.Compression.ZipFile]::Open($File, [IO.Compression.ZipArchiveMode]::Update)
    $rows = $Case.rows
    $depth = $rows[0].Count - 1
    $end = $rows.Count + 1
    $size = [char](65 + $depth)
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
            foreach ($dimension in @(@('strDim', 0), @('numDim', $depth))) {
                $node = $record.SelectSingleNode("cx:$($dimension[0])", $ns)
                $node.RemoveAll()
                $category = $dimension[1] -eq 0
                $node.SetAttribute('type', $(if ($category) { 'cat' } else { 'size' }))
                $formula = $document.CreateElement('cx', 'f', $cx)
                if ($category) {
                    $formula.SetAttribute('dir', 'col')
                    $formula.InnerText = 'Sheet1!$A$2:${0}${1}' -f [char](64 + $depth), $end
                } else {
                    $formula.InnerText = 'Sheet1!${0}$2:${0}${1}' -f $size, $end
                }
                [void]$node.AppendChild($formula)
                $columns = if ($category) { ($depth - 1)..0 } else { @($depth) }
                foreach ($column in $columns) {
                    $level = $document.CreateElement('cx', 'lvl', $cx)
                    $level.SetAttribute('ptCount', [string]$rows.Count)
                    if (!$category) { $level.SetAttribute('formatCode', 'General') }
                    for ($index = 0; $index -lt $rows.Count; $index++) {
                        $value = $rows[$index][$column]
                        if ($null -eq $value) { continue }
                        $point = $document.CreateElement('cx', 'pt', $cx)
                        $point.SetAttribute('idx', [string]$index)
                        $point.InnerText = [string]$value
                        [void]$level.AppendChild($point)
                    }
                    [void]$node.AppendChild($level)
                }
            }
            $series = $document.SelectSingleNode('//cx:series', $ns)
            $seriesName = $document.CreateElement('cx', 'tx', $cx)
            $seriesName.InnerXml = ('<cx:txData xmlns:cx="{0}"><cx:f>Sheet1!${1}$1</cx:f><cx:v>Amount</cx:v></cx:txData>' -f $cx, $size)
            [void]$series.PrependChild($seriesName)
            $title = $document.SelectSingleNode('//cx:chart/cx:title', $ns)
            $title.InnerXml = "<cx:tx><cx:rich xmlns:a='$a'><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz='1800'/><a:t>Portfolio</a:t></a:r></a:p></cx:rich></cx:tx>"
            if ($Case.styled) {
                $labels = $series.SelectSingleNode('cx:dataLabels', $ns)
                $colors = [ordered]@{ '1' = 'B754A7'; '2' = '2468A3'; '3' = 'F28727' }
                foreach ($index in $colors.Keys) {
                    $point = $document.CreateElement('cx', 'dataPt', $cx)
                    $point.SetAttribute('idx', $index)
                    $point.InnerXml = "<cx:spPr xmlns:cx='$cx'><a:solidFill xmlns:a='$a'><a:srgbClr val='$($colors[$index])'/></a:solidFill></cx:spPr>"
                    [void]$series.InsertBefore($point, $labels)
                }
            }
        }
        $headers = @(1..$depth | ForEach-Object { "Level $_" }) + @('Amount')
        Add-ChartReferenceWorkbook $archive $chartPart 'HierarchyWorkbook' $headers $rows
    } finally { $archive.Dispose() }
}

function Confirm-HierarchyReference([string]$File, [int]$Type, [string]$Title, [string]$Image) {
    Invoke-ChartReferencePowerPoint {
        param($app)
        $deck = $app.Presentations.Open($File, -1, 0, 0)
        try {
            $slide = $deck.Slides.Item(1)
            $chart = $slide.Shapes.Item(1).Chart
            if ($chart.ChartType -ne $Type -or $chart.ChartTitle.Text -cne $Title) {
                throw "PowerPoint 重开后层级图类型或标题不符：$File"
            }
            if ($Image) { $slide.Export($Image, 'PNG', 1280, 720) }
        } finally { $deck.Close() }
    }
}

$seeds = @{}
$types = @{ treemap = 117; sunburst = 120 }
foreach ($kind in @('treemap', 'sunburst')) {
    $seed = Join-Path $directory "$kind-seed.pptx"
    New-HierarchySeed $types[$kind] $seed
    $seeds[$kind] = $seed
}
$cases | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath (Join-Path $directory 'hierarchy-cases.json') -Encoding utf8NoBOM
foreach ($case in $cases) {
    $file = Join-Path $directory "$($case.name).pptx"
    Copy-Item -LiteralPath $seeds[$case.kind] -Destination $file
    Set-HierarchyReference $file $case
    Confirm-HierarchyReference $file $types[$case.kind] 'Portfolio' (Join-Path $directory "$($case.name).png")
}
$reports = @(foreach ($case in $cases) {
    $file = Join-Path $directory "$($case.name).pptx"
    for ($attempt = 0; $attempt -lt 2; $attempt++) {
        $output = @(node "$PSScriptRoot/verify-ui.cjs" $file $directory $edge chart-hierarchy $case.name 2>&1)
        if ($LASTEXITCODE -eq 0) { break }
        if ($attempt -or ($output -join [Environment]::NewLine) -notmatch 'net::ERR_UNSAFE_PORT') {
            throw "层级图浏览器回归失败：$($case.name)$([Environment]::NewLine)$($output -join [Environment]::NewLine)"
        }
    }
    $report = $output | ConvertFrom-Json
    if (!$report.fixture) { throw "层级图浏览器回归缺少结果：$($case.name)" }
    if ($report.saved) {
        Confirm-HierarchyReference $report.saved $types[$case.kind] 'Reviewed hierarchy'
    }
    $report
})
@{ cases = $reports; powerPointReopened = $true } | ConvertTo-Json -Depth 7 -Compress
