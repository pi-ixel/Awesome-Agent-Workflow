param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$OfficeCli
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '单点标签.pptx'
$oracle = Join-Path $dir 'OfficeCLI 单点标签.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $slide = $deck.Slides.Add(1,12)
    $chart = $slide.Shapes.AddChart(51,64,54,620,380).Chart
    $series = $chart.SeriesCollection(1)
    $series.ApplyDataLabels(2)
    $series.Points(1).DataLabel.Text = '已验收'
    $series.Points(3).DataLabel.NumberFormat = '0.0%'
    $deck.SaveAs($source,24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $source).Hash
Copy-Item -LiteralPath $source -Destination $oracle
& $OfficeCli set $oracle '/slide[1]/chart[1]' --prop 'dataLabel1.text=复核完成' --prop 'dataLabel1.x=0.18' --prop 'dataLabel1.y=0.22' --prop 'dataLabel1.w=0.15' --prop 'dataLabel1.h=0.08' | Out-Null
if ($LASTEXITCODE) { throw 'OfficeCLI 单点标签命令失败' }
& $OfficeCli close $oracle | Out-Null

$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-point-labels'
if ($LASTEXITCODE) { throw '单点标签画布验收失败' }
$report = $report | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '样本原件被修改' }

function Read-Points([string]$Path, [string]$Image) {
    $deck = $app.Presentations.Open($Path,-1,0,0)
    try {
        $slide = $deck.Slides.Item(1)
        if ($Image) { $slide.Export($Image,'PNG',960,540) }
        $chart = $slide.Shapes.Item(1).Chart
        $first = $chart.SeriesCollection(1)
        $second = $chart.SeriesCollection(2)
        $native = $first.Points(1).DataLabel
        $fromUi = $second.Points(2).DataLabel
        [pscustomobject]@{
            First = @($native.Text,$native.Left,$native.Top,$native.Width,$native.Height)
            ExistingPercent = $first.Points(3).DataLabel.NumberFormat
            ExistingPosition = [int]$first.Points(3).DataLabel.Position
            Second = @($fromUi.Text,$fromUi.Left,$fromUi.Top)
            AutoLabel = $chart.SeriesCollection(3).Points(4).DataLabel.Text
            ExtraLegendKeys = [bool]$fromUi.ShowLegendKey -or [bool]$chart.SeriesCollection(3).Points(4).DataLabel.ShowLegendKey
            NeighborsStillHidden = @(1,3,4 | Where-Object {
                $item = $second.Points($_).DataLabel
                $item.Text -or $item.ShowValue -or $item.ShowCategoryName -or $item.ShowSeriesName
            }).Count -eq 0
            Area = @($chart.ChartArea.Width,$chart.ChartArea.Height)
        }
    } finally { $deck.Close() }
}
$image = Join-Path (Split-Path -Parent $report.saved) 'PowerPoint 单点标签.png'
$actual = Read-Points $report.saved $image
$expected = Read-Points $oracle
if ($actual.First[0] -cne '复核完成' -or $actual.First[0] -cne $expected.First[0] -or
    [Math]::Abs($actual.First[1] - $expected.First[1]) -gt 1 -or
    [Math]::Abs($actual.First[2] - $expected.First[2]) -gt 1 -or
    $actual.ExistingPercent -cne '0.0%' -or $actual.ExistingPosition -ne 3 -or !$actual.NeighborsStillHidden -or
    $actual.Second[0] -cne '下一步' -or $actual.AutoLabel -cne '5' -or $actual.ExtraLegendKeys -or
    [Math]::Abs($actual.Second[1] / $actual.Area[0] - 0.54) -gt 0.02 -or
    [Math]::Abs($actual.Second[2] / $actual.Area[1] - 0.32) -gt 0.02) {
    throw "重开后的单点文字、布局或相邻标签状态不一致：$($actual | ConvertTo-Json -Depth 5) 对照 $($expected | ConvertTo-Json -Depth 5)"
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$before = [IO.Compression.ZipFile]::OpenRead($source)
$after = [IO.Compression.ZipFile]::OpenRead($report.saved)
try {
    $path = 'ppt/charts/chart1.xml'
    foreach ($entry in $before.Entries) {
        if ($entry.FullName -eq $path) { continue }
        $new = $after.GetEntry($entry.FullName)
        if (!$new -or $new.Crc32 -ne $entry.Crc32 -or $new.Length -ne $entry.Length) {
            throw "单点标签改动触及非图表部件：$($entry.FullName)"
        }
    }
    $reader = [IO.StreamReader]::new($after.GetEntry($path).Open())
    try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $fields = $xml.SelectNodes("//*[local-name()='dLbls']/*[local-name()='dLbl']/*[local-name()='layout']/*[local-name()='manualLayout']/*") |
        ForEach-Object { "$($_.LocalName)=$($_.GetAttribute('val'))" }
    if ('w=0.15' -notin $fields -or 'h=0.08' -notin $fields -or 'x=0.54' -notin $fields -or 'y=0.32' -notin $fields) {
        throw "单点标签的原生布局写入不完整：$fields"
    }
} finally {
    $after.Dispose()
    $before.Dispose()
}
[pscustomobject]@{Saved=$report.saved; Canvas=$report.canvas; PowerPoint=$image; OfficeCli=$oracle; Points=$actual} | ConvertTo-Json -Depth 8 -Compress
