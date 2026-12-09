param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$OfficeCli,
    [switch]$SwitchGrouping,
    [switch]$SwitchDirection,
    [switch]$LegendOrder,
    [ValidateSet('column','bar','line','columnStacked','columnPercentStacked','barStacked','barPercentStacked','lineStacked','linePercentStacked')]
    [string]$Type = 'column'
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '交付进展.pptx'
$oracle = Join-Path $dir 'OfficeCLI 数据对照.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
if ($LegendOrder) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    $colors = @(0x21EF84, 0xD94D22, 0x2A8CD8)
    $positions = [ordered]@{ right=-4152; bottom=-4107; top=-4160; left=-4131; topRight=2 }
    function Get-NativeLegendOrder($chart) {
        $entries = $chart.Legend.LegendEntries()
        for ($i = 1; $i -le $entries.Count; $i++) {
            $rgb = $entries.Item($i).LegendKey.Format.Fill.ForeColor.RGB
            $series = [array]::IndexOf($colors, $rgb)
            if ($series -lt 0) { throw "无法识别图例条目颜色 $rgb" }
            $series
        }
    }
    try {
        $cases = @(
            @(51,620,380,0), @(52,620,380,0), @(53,440,250,14),
            @(57,620,180,0), @(58,440,250,14), @(59,300,220,14)
        )
        $native = foreach ($case in $cases) {
            $kind, $width, $height, $font = $case
            $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
            $chart = $slide.Shapes.AddChart($kind, 64, 54, $width, $height).Chart
            if ($font) { $chart.Legend.Font.Size = $font }
            for ($i = 0; $i -lt $colors.Count; $i++) {
                $fill = $chart.SeriesCollection($i + 1).Format.Fill
                $fill.Solid()
                $fill.ForeColor.RGB = $colors[$i]
            }
            $orders = [ordered]@{}
            foreach ($position in $positions.GetEnumerator()) {
                $chart.Legend.Position = $position.Value
                $orders[$position.Key] = @(Get-NativeLegendOrder $chart)
            }
            $chart.Legend.Position = $positions.right
            $orders
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $deck = $app.Presentations.Open($source, -1, 0, 0)
    try {
        for ($i = 0; $i -lt $native.Count; $i++) {
            $entries = $deck.Slides.Item($i + 1).Shapes.Item(1).Chart.Legend.LegendEntries()
            $native[$i].rightKeys = @(for ($j = 1; $j -le $entries.Count; $j++) {
                $key = $entries.Item($j).LegendKey
                [pscustomobject]@{ x=$key.Left; y=$key.Top; width=$key.Width; height=$key.Height }
            })
        }
    } finally { $deck.Close() }
    ConvertTo-Json -InputObject @($native) -Depth 4 |
        Set-Content -LiteralPath (Join-Path $dir 'legend-orders.json') -Encoding utf8
    $hash = (Get-FileHash -LiteralPath $source).Hash
    $report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-legend-order'
    if ($LASTEXITCODE) { throw '图例顺序验收失败' }
    if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '原始样本文稿被写入' }
    $result = $report | ConvertFrom-Json
    $reopened = $app.Presentations.Open($result.saved, -1, 0, 0)
    try {
        $chart = $reopened.Slides.Item(2).Shapes.Item(1).Chart
        if (($order = @(Get-NativeLegendOrder $chart) -join ',') -ne '2,0') {
            throw "PowerPoint 重开后的手动图例顺序不符：$order"
        }
        if ($chart.SeriesCollection().Count -ne 3) { throw '隐藏图例改变了源数据系列' }
    } finally { $reopened.Close() }
    $report
    return
}
if ($SwitchGrouping -or $SwitchDirection) {
    $fixture = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-grouping-create'
    if ($LASTEXITCODE) { throw '创建图表样本文稿失败' }
    $source = ($fixture | ConvertFrom-Json).saved
    Write-Host "样本 $source"
    $original = (Get-FileHash -LiteralPath $source).Hash
    $mode = if ($SwitchDirection) { 'chart-direction-switch' } else { 'chart-grouping-switch' }
    $report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
    if ($LASTEXITCODE) { throw '图表切换验收失败' }
    if ((Get-FileHash -LiteralPath $source).Hash -ne $original) { throw '原始样本文稿被写入' }
    $result = $report | ConvertFrom-Json
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Open($result.saved,-1,0,0)
    try {
        $slide = $deck.Slides.Item(1)
        $expected = if ($SwitchDirection) { @(@(57), @(51), @(4,65), @(1)) } else { @(@(53), @(59), @(64,67), @(77)) }
        $actual = for ($i = 1; $i -le 4; $i++) {
            $chart = $slide.Shapes.Item($i).Chart
            $kind = [int]$chart.ChartType
            $series = $chart.SeriesCollection()
            if ($kind -notin $expected[$i - 1] -or $series.Count -ne 2 -or
                ($series.Item(1).Values -join ',') -ne '1,2,3' -or
                ($series.Item(2).Values -join ',') -ne '2,4,6') {
                throw "图表 $i 重开后类型或数值有误：$kind"
            }
            $kind
        }
        [pscustomobject]@{Types = $actual; Saved = $result.saved} | ConvertTo-Json -Compress
    } finally { $deck.Close() }
    return
}
if (!$OfficeCli) { throw '请指定 OfficeCLI 路径，或使用 -SwitchGrouping 或 -SwitchDirection' }
function Invoke-OfficeCli {
    & $OfficeCli @args | Out-Null
    if ($LASTEXITCODE) { throw "OfficeCLI 调用失败：$args" }
}
Invoke-OfficeCli create $source
Invoke-OfficeCli add $source / --type slide
Invoke-OfficeCli add $source '/slide[1]' --type chart --prop "type=$Type" --prop 'title=交付进展' --prop 'categories=调研,开发,验证' --prop 'data=计划:10,16,12;完成:10,12,9' --prop 'colors=9CB6CC,295B87' --prop 'legend=bottom' --prop 'x=90pt' --prop 'y=70pt' --prop 'width=650pt' --prop 'height=380pt'
Invoke-OfficeCli close $source
$original = (Get-FileHash -LiteralPath $source).Hash
Copy-Item -LiteralPath $source -Destination $oracle
Invoke-OfficeCli set $oracle '/slide[1]/chart[1]' --prop 'series1=计划:10,16,13' --prop 'series2=已交付:10,17,9' --prop 'categories=调研,开发,验收'
Invoke-OfficeCli close $oracle
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Open($source,-1,0,0)
try {
    $deck.Slides.Item(1).Export((Join-Path $dir 'reference-1.png'),'PNG',960,540)
} finally { $deck.Close() }
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart'
if ($LASTEXITCODE) { throw '图表画布验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $original) { throw '原始样本文稿被写入' }
$report = $report | ConvertFrom-Json
function Read-Chart([string]$Path, [string]$Image) {
    $deck = $app.Presentations.Open($Path,-1,0,0)
    try {
        $slide = $deck.Slides.Item(1)
        if ($Image) { $slide.Export($Image,'PNG',960,540) }
        $frame = $slide.Shapes.Item(1)
        $chart = $frame.Chart
        $series = $chart.SeriesCollection()
        [pscustomobject]@{
            Title = $chart.ChartTitle.Text
            Kind = [int]$chart.ChartType
            Colors = @($series.Item(1).Format.Fill.ForeColor.RGB, $series.Item(2).Format.Fill.ForeColor.RGB)
            Categories = @($series.Item(1).XValues)
            Names = @($series.Item(1).Name, $series.Item(2).Name)
            Values = @(@($series.Item(1).Values), @($series.Item(2).Values))
            Frame = @($frame.Left, $frame.Top, $frame.Width, $frame.Height)
            Legend = [int]$chart.Legend.Position
        }
    } finally { $deck.Close() }
}
$powerpoint = Join-Path (Split-Path -Parent $report.saved) 'PowerPoint 图表.png'
$actual = Read-Chart $report.saved $powerpoint
$expected = Read-Chart $oracle ''
$nativeTypes = @{
    columnStacked = @(52)
    columnPercentStacked = @(53)
    barStacked = @(58)
    barPercentStacked = @(59)
    lineStacked = @(63,66)
    linePercentStacked = @(64,67)
}
if ($nativeTypes.ContainsKey($Type) -and $actual.Kind -notin $nativeTypes[$Type]) {
    throw "保存后图表的原生堆积类型有误：$Type -> $($actual.Kind)"
}
if (($actual | ConvertTo-Json -Depth 5 -Compress) -cne ($expected | ConvertTo-Json -Depth 5 -Compress)) {
    throw "重开后的图表与 OfficeCLI 对照不一致。`n$($actual | ConvertTo-Json -Depth 5)`n$($expected | ConvertTo-Json -Depth 5)"
}
if (($actual.Values[0] -join ',') -ne '10,16,13' -or ($actual.Values[1] -join ',') -ne '10,17,9' -or
    ($actual.Categories -join ',') -cne '调研,开发,验收' -or $actual.Names[1] -cne '已交付') {
    throw 'PowerPoint 未读到完整的编辑路线'
}
[pscustomobject]@{Type=$Type; Saved=$report.saved; Canvas=$report.canvas; PowerPoint=$powerpoint; Values=$actual.Values; Reference=$oracle} | ConvertTo-Json -Depth 5 -Compress
