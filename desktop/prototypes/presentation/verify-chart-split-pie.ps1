param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$fixture = Join-Path $directory '复合饼图.pptx'
$seed = Join-Path $directory '普通饼图种子.pptx'
$descriptor = Join-Path $directory 'seed-session.json'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$exe = if ($env:AAW_SLIDES_EXE) { $env:AAW_SLIDES_EXE } else { Join-Path $PSScriptRoot 'target/release/aaw-slides.exe' }

$base = @(42, 31, 15, 8, 4)
$signed = @(42, -31, 15, 8, 4)
$cases = @(
    @{ name = '自动复合饼图'; kind = 'pieOfPie'; mode = 'auto'; detail = @(3, 4); values = $base },
    @{ name = '自动复合条饼图'; kind = 'barOfPie'; mode = 'auto'; detail = @(3, 4); values = $base },
    @{ name = '自动分组不按大小排序'; kind = 'pieOfPie'; mode = 'auto'; detail = @(4, 5, 6); values = @(42, 4, 31, 3, 15, 8, 6) },
    @{ name = '按位置'; kind = 'pieOfPie'; mode = 'pos'; threshold = 3; detail = @(2, 3, 4); values = $base },
    @{ name = '严格数值阈值'; kind = 'pieOfPie'; mode = 'val'; threshold = 15; detail = @(3, 4); values = $base },
    @{ name = '严格百分比阈值'; kind = 'barOfPie'; mode = 'percent'; threshold = 8; detail = @(4); values = $base },
    @{ name = '带符号数值'; kind = 'pieOfPie'; mode = 'val'; threshold = 10; detail = @(1, 3, 4); values = $signed },
    @{ name = '带符号百分比'; kind = 'barOfPie'; mode = 'percent'; threshold = 8; detail = @(1, 4); values = $signed },
    @{ name = '自定义不相邻条块'; kind = 'barOfPie'; mode = 'cust'; detail = @(1, 3); values = $base },
    @{ name = '空次图'; kind = 'barOfPie'; mode = 'val'; threshold = 1; detail = @(); values = $base },
    @{ name = '全部归入次图'; kind = 'pieOfPie'; mode = 'val'; threshold = 99; detail = @(0, 1, 2, 3, 4); values = $base },
    @{ name = '汇总扇区样式'; kind = 'pieOfPie'; mode = 'cust'; detail = @(1, 3); values = $base;
       aggregateLabel = 'Combined custom'; aggregateFill = '#FF00FF' }
)
foreach ($case in $cases) {
    $names = @('North', 'East', 'South', 'West', 'Other')
    $case.categories = if ($case.values.Count -eq $names.Count) {
        $names
    } else {
        @(1..$case.values.Count | ForEach-Object { "Point $_" })
    }
}
$edit = @{ index = 0; kind = 'barOfPie'; gapWidth = 64; secondSize = 58; detail = @(1, 3); connectorColor = '#224466' }

# Start with linked data so PowerPoint can convert chart types without replacing their workbook caches.
$start = [Diagnostics.ProcessStartInfo]::new($exe)
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardOutput = $true
foreach ($argument in 'create', $seed, '--session', $descriptor) { $start.ArgumentList.Add($argument) }
$server = [Diagnostics.Process]::Start($start)
try {
    $addressTask = $server.StandardOutput.ReadLineAsync()
    if (!$addressTask.Wait(15000) -or !$addressTask.Result) { throw '创建饼图种子的草稿服务未就绪' }
    $address = [uri]$addressTask.Result
    $state = & $exe get --session $descriptor | ConvertFrom-Json
    for ($index = 0; $index -lt $cases.Count; $index++) {
        $case = $cases[$index]
        if ($index) {
            $state = & $exe add "/slide[$index]" --expect-version $state.orderVersion --session $descriptor | ConvertFrom-Json
            if ($LASTEXITCODE -ne 0) { throw "添加样本页失败：$($case.name)" }
        }
        $state = & $exe add "/slide[$($index + 1)]" --type chart --session $descriptor --expect-version $state.orderVersion `
            --prop 'chartType=pie' --prop "title=$($case.name)" --prop "categories=$($case.categories -join ',')" `
            --prop "data=Weight:$($case.values -join ',')" --prop 'x=75pt' --prop 'y=50pt' `
            --prop 'width=650pt' --prop 'height=415pt' --prop 'legend=bottom' | ConvertFrom-Json
        if ($LASTEXITCODE -ne 0) { throw "添加饼图种子失败：$($case.name)" }
    }
    [void](Invoke-RestMethod -Uri ([uri]::new($address, '/cmd')) -Method Post -ContentType 'application/json' `
        -Headers @{ Authorization = "Bearer $($address.Fragment.TrimStart('#'))" } -Body '{"op":"save"}')
} finally {
    if (!$server.HasExited) { $server.Kill() }
    $server.Dispose()
}

$powerPoint = New-Object -ComObject PowerPoint.Application
$types = @{ pieOfPie = 68; barOfPie = 71 }
$modes = @{ pos = 1; val = 2; percent = 3; cust = 4 }
function Get-SecondaryPoints($Series, [int]$Count) {
    for ($index = 0; $index -lt $Count; $index++) {
        if ($Series.Points($index + 1).SecondaryPlot) { $index }
    }
}
$deck = $powerPoint.Presentations.Open($seed, -1, 0, 0)
try {
    for ($index = 0; $index -lt $cases.Count; $index++) {
        $case = $cases[$index]
        $chart = $deck.Slides.Item($index + 1).Shapes.Item(1).Chart
        $chart.ChartType = $types[$case.kind]
        $group = $chart.ChartGroups(1)
        $group.GapWidth = 80
        $group.SecondPlotSize = 68
        $series = $chart.SeriesCollection(1)
        if ($case.mode -ne 'auto') { $group.SplitType = $modes[$case.mode] }
        if ($case.ContainsKey('threshold')) { $group.SplitValue = $case.threshold }
        if ($case.mode -eq 'cust') {
            for ($point = 0; $point -lt $case.values.Count; $point++) {
                $series.Points($point + 1).SecondaryPlot = $case.detail -contains $point
            }
        }
        if ($case.aggregateLabel) {
            $series.HasDataLabels = $true
            $series.DataLabels().ShowCategoryName = $true
            $point = $series.Points($case.values.Count + 1)
            $point.Format.Fill.Solid()
            $point.Format.Fill.ForeColor.RGB = 0xFF00FF
            $point.DataLabel.Text = $case.aggregateLabel
        }
        if ((@(Get-SecondaryPoints $series $case.values.Count) -join ',') -cne ($case.detail -join ',')) {
            throw "PowerPoint 样本的次图成员不符：$($case.name)"
        }
    }
    $deck.SaveCopyAs($fixture, 24)
} finally { $deck.Close() }

@{ cases = $cases; edit = $edit } | ConvertTo-Json -Depth 6 | Set-Content (Join-Path $directory 'split-pie.json') -Encoding utf8NoBOM
$report = node "$PSScriptRoot/verify-ui.cjs" $fixture $directory $edge chart-split-pie | ConvertFrom-Json
if ($LASTEXITCODE -ne 0 -or !$report.saved) { throw '复合饼图浏览器回归失败' }
$reopened = $powerPoint.Presentations.Open($report.saved, -1, 0, 0)
try {
    $chart = $reopened.Slides.Item($edit.index + 1).Shapes.Item(1).Chart
    $group = $chart.ChartGroups(1)
    $series = $chart.SeriesCollection(1)
    $source = $cases[$edit.index]
    if ($chart.ChartType -ne $types[$edit.kind] -or $group.SplitType -ne $modes.cust -or
        $group.GapWidth -ne $edit.gapWidth -or $group.SecondPlotSize -ne $edit.secondSize -or
        (@(Get-SecondaryPoints $series $source.values.Count) -join ',') -cne ($edit.detail -join ',') -or
        (@($series.Values | Select-Object -First $source.values.Count) -join ',') -cne ($source.values -join ',') -or
        (@($series.XValues | Select-Object -First $source.categories.Count) -join ',') -cne ($source.categories -join ',')) {
        throw 'PowerPoint 重开后复合饼图的拆分设置或原始数据不符'
    }
} finally { $reopened.Close() }
$report | ConvertTo-Json -Depth 4 -Compress
