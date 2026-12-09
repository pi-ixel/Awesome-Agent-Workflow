param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$OfficeCli,
    [ValidateSet('column','bar','line')][string]$Type = 'column'
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '坐标轴.pptx'
$oracle = Join-Path $dir 'OfficeCLI 坐标轴.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $slide = $deck.Slides.Add(1,12)
    $typeId = @{column=51;bar=57;line=65}[$Type]
    $chart = $slide.Shapes.AddChart($typeId,64,54,620,380).Chart
    $axis = $chart.Axes(2)
    $axis.HasTitle = $true
    $axis.AxisTitle.Text = '旧数值轴'
    $axis.AxisTitle.Font.Italic = $true
    $deck.SaveAs($source,24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $source).Hash
Copy-Item -LiteralPath $source -Destination $oracle
& $OfficeCli set $oracle '/slide[1]/chart[1]' --prop 'catTitle=交付阶段' --prop 'axisTitle=完成量' --prop 'axisNumFmt=#,##0.00' | Out-Null
if ($LASTEXITCODE) { throw 'OfficeCLI 坐标轴命令失败' }
& $OfficeCli close $oracle | Out-Null

$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-axes'
if ($LASTEXITCODE) { throw '坐标轴画布验收失败' }
$report = $report | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '样本原件被修改' }

function Read-Axes([string]$Path, [string]$Image) {
    $deck = $app.Presentations.Open($Path,-1,0,0)
    try {
        $slide = $deck.Slides.Item(1)
        if ($Image) { $slide.Export($Image,'PNG',960,540) }
        $chart = $slide.Shapes.Item(1).Chart
        [pscustomobject]@{
            Category=$chart.Axes(1).AxisTitle.Text
            Value=$chart.Axes(2).AxisTitle.Text
            ValueFormat=$chart.Axes(2).TickLabels.NumberFormat
            ValueLinked=[bool]$chart.Axes(2).TickLabels.NumberFormatLinked
            ValueItalic=[bool]$chart.Axes(2).AxisTitle.Font.Italic
        }
    } finally { $deck.Close() }
}
$image = Join-Path (Split-Path -Parent $report.saved) 'PowerPoint 坐标轴.png'
$actual = Read-Axes $report.saved $image
$expected = Read-Axes $oracle
if ($actual.Category -cne '交付阶段' -or $actual.Value -cne '完成量' -or
    $actual.Category -cne $expected.Category -or $actual.Value -cne $expected.Value -or
    $actual.ValueFormat -cne '#,##0.00' -or $actual.ValueFormat -cne $expected.ValueFormat -or
    $actual.ValueLinked -or !$actual.ValueItalic) {
    throw "重开后的坐标轴标题或刻度格式不一致：$($actual | ConvertTo-Json -Depth 4) 对照 $($expected | ConvertTo-Json -Depth 4)"
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$before = [IO.Compression.ZipFile]::OpenRead($source)
$after = [IO.Compression.ZipFile]::OpenRead($report.saved)
try {
    foreach ($entry in $before.Entries) {
        if ($entry.FullName -eq 'ppt/charts/chart1.xml') { continue }
        $new = $after.GetEntry($entry.FullName)
        if (!$new -or $new.Crc32 -ne $entry.Crc32 -or $new.Length -ne $entry.Length) {
            throw "坐标轴改动触及非图表部件：$($entry.FullName)"
        }
    }
} finally {
    $after.Dispose()
    $before.Dispose()
}
[pscustomobject]@{Type=$Type; Saved=$report.saved; Canvas=$report.canvas; PowerPoint=$image; OfficeCli=$oracle; Axes=$actual} | ConvertTo-Json -Depth 8 -Compress
