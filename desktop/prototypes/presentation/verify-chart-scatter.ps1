param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '新建散点图.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$exe = if ($env:AAW_SLIDES_EXE) { $env:AAW_SLIDES_EXE } else { Join-Path $PSScriptRoot 'target/release/aaw-slides.exe' }
& $exe create $source | Out-Null
if ($LASTEXITCODE) { throw '创建空白文稿失败' }
$hash = (Get-FileHash -LiteralPath $source).Hash
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-scatter-author'
if ($LASTEXITCODE) { throw '新建散点图验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件被改写' }
$result = $result | ConvertFrom-Json
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $slide = $deck.Slides.Item(1)
    $markers = $slide.Shapes.Item(1).Chart
    $smooth = $slide.Shapes.Item(2).Chart
    if ($markers.ChartType -ne -4169 -or $smooth.ChartType -ne 72) { throw 'PowerPoint 重开的散点图类型不符' }
    if (($markers.SeriesCollection(1).XValues -join ',') -ne '1,2,3') { throw '默认散点的横坐标不符' }
    $axis = $smooth.Axes(1)
    if ($axis.ScaleType -ne -4133 -or $axis.LogBase -ne 10 -or $axis.MinimumScale -ne 1 -or $axis.MaximumScale -ne 100) {
        throw 'PowerPoint 重开的对数横轴不符'
    }
    $expectedX = '2,5,10', '1,6,13'
    $expectedY = '3,7,9', '4,6,11'
    for ($i = 1; $i -le 2; $i++) {
        $series = $smooth.SeriesCollection($i)
        if (($series.XValues -join ',') -ne $expectedX[$i - 1] -or ($series.Values -join ',') -ne $expectedY[$i - 1]) {
            throw "PowerPoint 重开的系列 $i 横纵坐标不符"
        }
    }
    [pscustomobject]@{Saved = $result.saved; MarkerType = $markers.ChartType; SmoothType = $smooth.ChartType; Series = 2} | ConvertTo-Json -Compress
} finally { $deck.Close() }
