param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
if (Get-Process -Name POWERPNT -ErrorAction SilentlyContinue) { throw 'PowerPoint 正在运行' }
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') '柱条边框.pptx' $dir $edge chart-bar-series-fill
if ($LASTEXITCODE) { throw '柱条编辑验收失败' }
$result = $result | ConvertFrom-Json
$hash = (Get-FileHash -LiteralPath $result.saved).Hash

$app = New-Object -ComObject PowerPoint.Application
try {
    $deck = $app.Presentations.Open($result.saved, -1, 0, 0)
    try {
        $column = ($deck.Slides.Item(1).Shapes | Where-Object HasChart -eq -1).Chart
        $series = $column.SeriesCollection(2)
        $line = $series.Format.Line
        $point = $series.Points(2).Format.Line
        if ($line.ForeColor.RGB -ne 0x875729 -or $line.Weight -ne 2 -or $line.DashStyle -ne 4 -or
            $point.ForeColor.RGB -ne 0x683A73 -or $point.Weight -ne 3) {
            throw 'PowerPoint 重开的系列或单点柱形边框不符'
        }
        $bar = ($deck.Slides.Item(2).Shapes | Where-Object HasChart -eq -1).Chart
        $series = $bar.SeriesCollection(1)
        if ($series.Format.Line.ForeColor.RGB -ne 0x647826 -or $series.Points(2).Format.Line.Visible -ne 0) {
            throw 'PowerPoint 重开未保留条形图的单点无边框'
        }
        foreach ($index in 1, 2) {
            $deck.Slides.Item($index).Export((Join-Path $dir "PowerPoint-$index.png"), 'PNG', 1280, 720)
        }
    } finally { $deck.Close() }
} finally { $app.Quit() }
if ((Get-FileHash -LiteralPath $result.saved).Hash -ne $hash) { throw 'PowerPoint 改写了测试文稿' }
[pscustomobject]@{ Saved = $result.saved; WorkbookUnchanged = $result.workbookUnchanged; PowerPointReopened = $true } |
    ConvertTo-Json -Compress
