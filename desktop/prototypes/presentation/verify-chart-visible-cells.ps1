param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$NativeFixture,
    [string]$Cli = $env:AAW_SLIDES_EXE,
    [string]$Edge = (Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe')
)
$ErrorActionPreference = 'Stop'
$root = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $root '图表可见单元格.pptx'
Add-Type -AssemblyName System.IO.Compression.FileSystem

if ($NativeFixture) {
    Copy-Item -LiteralPath $NativeFixture -Destination $source
} else {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        $slide = $deck.Slides.Add(1, 12)
        $shape = $slide.Shapes.AddChart2(-1, 51, 75, 45, 570, 340, $true)
        $deck.SaveAs($source, 24)
    } finally {
        $deck.Close()
    }
    $deck = $app.Presentations.Open($source, 0, 0, 0)
    try {
        $chart = $deck.Slides.Item(1).Shapes.Item(1).Chart
        $chart.ChartData.Activate()
        $book = $chart.ChartData.Workbook
        $sheet = $book.Worksheets.Item(1)
        $sheet.Rows.Item(3).Hidden = $true
        $sheet.Columns.Item(3).Hidden = $true
        $book.Close($true)
        $chart.PlotVisibleOnly = $true
        $chart.Refresh()
        $deck.Save()
    } finally {
        $deck.Close()
    }
}

function Read-VisibleCellParts([string]$Path) {
    $archive = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $hashes = @{}
        foreach ($entry in $archive.Entries) {
            $stream = $entry.Open()
            try { $hashes[$entry.FullName] = (Get-FileHash -InputStream $stream).Hash }
            finally { $stream.Dispose() }
        }
        $chart = [IO.StreamReader]::new($archive.GetEntry('ppt/charts/chart1.xml').Open())
        try { return @{ Hashes = $hashes; Chart = $chart.ReadToEnd() } }
        finally { $chart.Dispose() }
    } finally {
        $archive.Dispose()
    }
}

function Read-VisibleCellPowerPoint([string]$Path, [bool]$Visible, [string]$Image) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Open($Path, -1, 0, 0)
    try {
        $slide = $deck.Slides.Item(1)
        $chart = $slide.Shapes.Item(1).Chart
        if ([bool]$chart.PlotVisibleOnly -ne $Visible -or $chart.SeriesCollection().Count -ne 3 -or
            $chart.SeriesCollection(1).Points().Count -ne 4 -or
            @($chart.SeriesCollection(1).Values)[1] -ne 2.5) {
            throw 'PowerPoint 重开的可见单元格设置或数据缓存不符'
        }
        $slide.Export($Image, 'PNG', 1280, 720)
    } finally {
        $deck.Close()
    }
}

$before = Read-VisibleCellParts $source
$sourceHash = (Get-FileHash -LiteralPath $source).Hash
$reference = Join-Path $root 'reference-1.png'
Read-VisibleCellPowerPoint $source $true $reference
$previousCli = $env:AAW_SLIDES_EXE
try {
    if ($Cli) { $env:AAW_SLIDES_EXE = $Cli }
    $verify = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $root $Edge 'chart-visible-cells'
    if ($LASTEXITCODE -ne 0) { throw '图表可见单元格浏览器验收失败' }
} finally {
    $env:AAW_SLIDES_EXE = $previousCli
}
if ((Get-FileHash -LiteralPath $source).Hash -ne $sourceHash) { throw '验收原件被写入' }
$result = $verify | ConvertFrom-Json
$saved = $result.saved
$after = Read-VisibleCellParts $saved
$changed = @($before.Hashes.Keys | Where-Object { $before.Hashes[$_] -ne $after.Hashes[$_] })
if (@(Compare-Object ($before.Hashes.Keys | Sort-Object) ($after.Hashes.Keys | Sort-Object)).Count -ne 0 -or
    $changed.Count -ne 1 -or $changed[0] -ne 'ppt/charts/chart1.xml' -or
    $after.Chart -cne $before.Chart.Replace('<c:plotVisOnly val="1"/>', '<c:plotVisOnly val="0"/>')) {
    throw "可见单元格设置改写了图表缓存或其他部件：$changed"
}
$native = Join-Path $root 'PowerPoint重开.png'
Read-VisibleCellPowerPoint $saved $false $native
if ((Get-FileHash -LiteralPath $native).Hash -ne (Get-FileHash -LiteralPath $reference).Hash) {
    throw '两份 PowerPoint 渲染与既有缓存显示不同'
}
[pscustomobject]@{ Saved = $saved; Changed = $changed; CachedPoints = $result.cachedPoints; PowerPoint = $native } | ConvertTo-Json -Compress
