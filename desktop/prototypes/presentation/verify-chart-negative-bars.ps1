param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$CustomColor, [switch]$FillModes)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '负值柱条.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
if ($FillModes) {
    $deck = $app.Presentations.Add(0)
    try {
        $kinds = @(51,57,52,58,51)
        for ($i = 0; $i -lt $kinds.Count; $i++) {
            $slide = $deck.Slides.Add($i + 1, 12)
            $chart = $slide.Shapes.AddChart($kinds[$i], 64, 54, 620, 380).Chart
            $series = $chart.SeriesCollection(1)
            $series.Values = @(7,-4,9,-6)
            $series.InvertIfNegative = $true
            $series.Format.Fill.Solid()
            $series.Format.Fill.ForeColor.RGB = 0x1177AA
            if ($i -eq 4) {
                $point = $series.Points(2)
                $point.Format.Fill.Solid()
                $point.Format.Fill.ForeColor.RGB = 0x3D6BFA
            }
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }

    $gradient = '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="AA7711"/></a:gs><a:gs pos="30000"><a:srgbClr val="CD2A57"><a:alpha val="80000"/></a:srgbClr></a:gs><a:gs pos="100000"><a:srgbClr val="225577"/></a:gs></a:gsLst><a:lin ang="0" scaled="0"/></a:gradFill>'
    $pattern = '<a:pattFill prst="pct50"><a:fgClr><a:srgbClr val="AA7711"/></a:fgClr><a:bgClr><a:srgbClr val="225577"/></a:bgClr></a:pattFill>'
    $solid = '<a:solidFill><a:srgbClr val="AA7711"/></a:solidFill><a:ln><a:noFill/></a:ln>'
    $fills = @($gradient, $pattern, '<a:noFill/>', $solid, $solid)
    $invertExtension = '{6F2FDCE9-48DA-4B69-8628-5D25D57E5C99}'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::Open($source, 'Update')
    try {
        for ($i = 0; $i -lt $fills.Count; $i++) {
            $entry = $zip.GetEntry("ppt/charts/chart$($i + 1).xml")
            $xml = [xml]::new()
            $xml.PreserveWhitespace = $true
            $stream = $entry.Open()
            try { $xml.Load($stream) } finally { $stream.Dispose() }
            $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
            $ns.AddNamespace('c', 'http://schemas.openxmlformats.org/drawingml/2006/chart')
            $series = $xml.SelectSingleNode('(//c:ser)[1]', $ns)
            $series.SelectSingleNode('c:spPr', $ns).InnerXml = $fills[$i]
            $extension = $series.SelectSingleNode("c:extLst/c:ext[@uri='$invertExtension']", $ns)
            if ($i -eq 4) {
                $extension.InnerXml = '<c14:invertSolidFillFmt xmlns:c14="http://schemas.microsoft.com/office/drawing/2007/8/2/chart"><c14:spPr><a:solidFill><a:srgbClr val="C125D0"/></a:solidFill></c14:spPr></c14:invertSolidFillFmt>'
                $pointInversion = $series.SelectSingleNode('c:dPt/c:invertIfNegative', $ns)
                if ($pointInversion) { $null = $pointInversion.ParentNode.RemoveChild($pointInversion) }
            } elseif ($extension) {
                $null = $extension.ParentNode.RemoveChild($extension)
            }
            $path = $entry.FullName
            $entry.Delete()
            $stream = $zip.CreateEntry($path).Open()
            try { $xml.Save($stream) } finally { $stream.Dispose() }
        }
    } finally { $zip.Dispose() }

    $hash = (Get-FileHash -LiteralPath $source).Hash
    $report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-negative-fill-modes
    if ($LASTEXITCODE) { throw '负值反色填充验收失败' }
    $state = $report | ConvertFrom-Json
    if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '原件发生变化' }
    $deck = $app.Presentations.Open($state.saved, -1, 0, 0)
    try {
        $chart = $deck.Slides.Item(1).Shapes.Item(1).Chart
        $axis = $chart.Axes(2)
        if (!$axis.MinimumScaleIsAuto -or $axis.MinimumScale -ne -8 -or
            $axis.MaximumScale -ne 10 -or $axis.MajorUnit -ne 2) {
            throw '重开的柱形图自动数值轴不符'
        }
        $fill = $chart.SeriesCollection(1).Points(2).Format.Fill
        if ($fill.Type -ne 3 -or $fill.GradientStops.Count -ne 3) { throw '重开的负值渐变色标数不符' }
        $colors = @(0x775522, 0x572ACD, 0x1177AA)
        $positions = @(0, 0.7, 1)
        $transparencies = @(0, 0.2, 0)
        for ($i = 0; $i -lt $colors.Count; $i++) {
            $stop = $fill.GradientStops.Item($i + 1)
            if ($stop.Color.RGB -ne $colors[$i] -or
                [Math]::Abs($stop.Position - $positions[$i]) -gt 0.0001 -or
                [Math]::Abs($stop.Transparency - $transparencies[$i]) -gt 0.0001) {
                throw "重开的负值渐变色标 $($i + 1) 不符"
            }
        }
        $fill = $deck.Slides.Item(2).Shapes.Item(1).Chart.SeriesCollection(1).Points(2).Format.Fill
        if ($fill.ForeColor.RGB -ne 0x775522 -or $fill.BackColor.RGB -ne 0x1177AA) {
            throw '重开的负值图案颜色不符'
        }
        $series = $deck.Slides.Item(4).Shapes.Item(1).Chart.SeriesCollection(1)
        if ($series.Points(2).Format.Fill.ForeColor.RGB -ne 0xFFFFFF) { throw '重开的默认负值填充不符' }
        $series = $deck.Slides.Item(5).Shapes.Item(1).Chart.SeriesCollection(1)
        if ($series.Points(2).Format.Fill.ForeColor.RGB -ne 0xFFFFFF -or
            $series.Points(4).Format.Fill.ForeColor.RGB -ne 0xD025C1) { throw '重开的单点负值填充不符' }
    } finally { $deck.Close() }
    $report
    return
}

$deck = $app.Presentations.Add(-1)
try {
    $slide = $deck.Slides.Add(1, 12)
    $chart = $slide.Shapes.AddChart(51, 64, 54, 620, 380).Chart
    $series = $chart.SeriesCollection(1)
    $series.Values = @(7,-4,9,-6)
    $series.InvertIfNegative = $true
    $positiveColor = $series.Points(1).Format.Fill.ForeColor.RGB
    $series = $chart.SeriesCollection(2)
    $series.Values = @(-3,2,-5,3)
    $series.InvertIfNegative = $false
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }

$hash = (Get-FileHash -LiteralPath $source).Hash
$scope = if ($CustomColor) { 'custom' } else { 'default' }
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-negative-bars $scope
if ($LASTEXITCODE) { throw '负值反色验收失败' }
$state = $report | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '原件发生变化' }
$deck = $app.Presentations.Open($state.saved, -1, 0, 0)
try {
    $chart = $deck.Slides.Item(1).Shapes.Item(1).Chart
    if (!$chart.SeriesCollection(1).InvertIfNegative -or !$chart.SeriesCollection(2).InvertIfNegative -or
        $chart.SeriesCollection(3).InvertIfNegative -or
        $chart.SeriesCollection(2).Points(1).Format.Fill.ForeColor.RGB -ne 0x597722 -or
        ($chart.SeriesCollection(1).Values -join ',') -ne '7,-4,9,-6') {
        throw '重开的负值反色、单点颜色或系列数据不符'
    }
    if ($CustomColor -and ($chart.SeriesCollection(1).Points(1).Format.Fill.ForeColor.RGB -ne $positiveColor -or
        $chart.SeriesCollection(1).Points(2).Format.Fill.ForeColor.RGB -ne 0x6050B0 -or
        $chart.SeriesCollection(2).Points(3).Format.Fill.ForeColor.RGB -ne 0x93573B)) {
        throw 'PowerPoint 重开后的自定义负值颜色不符'
    }
} finally { $deck.Close() }
$report
