param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir 'title-layout-source.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    foreach ($kind in 51, 65, -4169, 5, 81) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $chart = $slide.Shapes.AddChart($kind, 64, 54, 550, 345).Chart
        $chart.HasTitle = $true
        $chart.ChartTitle.Text = 'Delivery status during the quarter'
        if ($slide.SlideIndex -eq 1) {
            $chart.ChartTitle.Text = "SMALL`nLARGE"
            $chart.ChartTitle.Format.TextFrame2.TextRange.Font.Size = 12
            $chart.ChartTitle.Characters(7,5).Font.Size = 36
        }
        $chart.ChartTitle.IncludeInLayout = ($slide.SlideIndex % 2 -eq 1)
        $chart.HasLegend = $false
        $chart.PlotArea.Format.Fill.Visible = -1
        $chart.PlotArea.Format.Fill.ForeColor.RGB = 0xE8F1F8
        if ($slide.SlideIndex -le 2) {
            $chart.ChartTitle.Left = 110
            $chart.ChartTitle.Top = 80
        }
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }

# 保留带有越界标题锚点的外部文件，PowerPoint 打开时会约束显示位置。
$zip = [IO.Compression.ZipFile]::Open($source, [IO.Compression.ZipArchiveMode]::Update)
try {
    $name = 'ppt/charts/chart2.xml'
    $entry = $zip.GetEntry($name)
    $reader = [IO.StreamReader]::new($entry.Open())
    try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $layout = $xml.SelectSingleNode("//*[local-name()='title']/*[local-name()='layout']/*[local-name()='manualLayout']")
    foreach ($node in 'x', 'y', 'w', 'h') {
        $value = switch ($node) { 'w' { '0.42' } 'h' { '0.2' } default { '0.95' } }
        $item = $layout.SelectSingleNode("*[local-name()='$node']")
        if (!$item) {
            $item = $xml.CreateElement($layout.Prefix, $node, $layout.NamespaceURI)
            $null = $layout.AppendChild($item)
        }
        $item.SetAttribute('val', $value)
    }
    $entry.Delete()
    $stream = $zip.CreateEntry($name).Open()
    try { $xml.Save($stream) } finally { $stream.Dispose() }
} finally { $zip.Dispose() }

$hash = (Get-FileHash -LiteralPath $source).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-title-layout
if ($LASTEXITCODE) { throw 'Chart title layout regression failed' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'Original file changed' }
$saved = ($report | ConvertFrom-Json).saved
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    foreach ($index in 1..5) {
        $chart = $deck.Slides.Item($index).Shapes.Item(1).Chart
        $title = $chart.ChartTitle
        $width = if ($index -eq 3) { 0.12 } else { 0.42 }
        $left = if ($index -eq 2) { 0.95 } elseif ($index -eq 4) { 0 } else { 0.24 }
        $top = if ($index -eq 2) { 0.95 } elseif ($index -eq 4) { 0 } else { 0.28 }
        $expected = @(([Math]::Min($left, 1 - $width) * $chart.ChartArea.Width - 4),
            ([Math]::Min($top, 0.8) * $chart.ChartArea.Height - 4),
            ($width * $chart.ChartArea.Width), (0.2 * $chart.ChartArea.Height))
        $actual = @($title.Left, $title.Top, $title.Width, $title.Height)
        for ($axis = 0; $axis -lt 4; $axis++) {
            if ([Math]::Abs($expected[$axis] - $actual[$axis]) -gt 0.5) {
                throw "PowerPoint title layout differs on slide $index, axis $axis. Actual $($actual[$axis]), expected $($expected[$axis])"
            }
        }
        if ($title.IncludeInLayout -ne ($index % 2 -eq 1)) { throw "Title overlay changed on slide $index" }
        if ($index -eq 1 -and (($title.Text -replace '[\r\n]+', '|') -ne 'SMALL|LARGE' -or
            $title.Characters(1,5).Font.Size -ne 12 -or $title.Characters(7,5).Font.Size -ne 36)) {
            throw 'PowerPoint did not preserve the embedded title break and run sizes'
        }
    }
} finally { $deck.Close() }
$report
