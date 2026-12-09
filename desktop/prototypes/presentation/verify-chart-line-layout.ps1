param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '折线轴布局.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$exe = if ($env:AAW_SLIDES_EXE) { $env:AAW_SLIDES_EXE } else { Join-Path $PSScriptRoot 'target/release/aaw-slides.exe' }
& $exe create $source | Out-Null
if ($LASTEXITCODE) { throw '创建空白文稿失败' }
$author = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-empty-author'
if ($LASTEXITCODE) { throw '新建带空值的折线图失败' }
$author = $author | ConvertFrom-Json
$hash = (Get-FileHash -LiteralPath $author.saved).Hash
$edited = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $author.saved $dir $edge 'chart-line-layout'
if ($LASTEXITCODE) { throw '折线轴布局画布验收失败' }
$edited = $edited | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $author.saved).Hash -ne $hash) { throw '折线图样本原件被改写' }

$app = New-Object -ComObject PowerPoint.Application
$image = Join-Path (Split-Path -Parent $edited.saved) 'PowerPoint 折线横轴与空值.png'
function Assert-NativeLayout($Path, [bool]$Between, [bool]$Reverse, [int]$Blanks, $Image) {
    $deck = $app.Presentations.Open($Path,-1,0,0)
    try {
        $slide = $deck.Slides.Item(1)
        $chart = $slide.Shapes.Item(1).Chart
        $axis = $chart.Axes(1)
        $values = @($chart.SeriesCollection(1).Values)
        if ([bool]$axis.AxisBetweenCategories -ne $Between -or [bool]$axis.ReversePlotOrder -ne $Reverse -or
            $chart.DisplayBlanksAs -ne $Blanks -or $values.Count -ne 3 -or
            $values[0] -ne 4 -or $null -ne $values[1] -or $values[2] -ne 5) {
            throw 'PowerPoint 重开后的横轴位置、类别方向或空值配置不一致'
        }
        if ($Image) { $slide.Export($Image,'PNG',960,540) }
    } finally { $deck.Close() }
}
Assert-NativeLayout $author.saved $false $false 1
Assert-NativeLayout $edited.saved $true $true 2 $image

Add-Type -AssemblyName System.IO.Compression.FileSystem
$before = [IO.Compression.ZipFile]::OpenRead($author.saved)
$after = [IO.Compression.ZipFile]::OpenRead($edited.saved)
try {
    $chartPath = ($before.Entries | Where-Object FullName -Like 'ppt/charts/chart*.xml').FullName
    foreach ($entry in $before.Entries) {
        if ($entry.FullName -eq $chartPath) { continue }
        if ($after.GetEntry($entry.FullName).Crc32 -ne $entry.Crc32) {
            throw "横轴布局更改修改了其他文稿部件：$($entry.FullName)"
        }
    }
} finally { $after.Dispose(); $before.Dispose() }
foreach ($group in @('stacked','percentStacked')) {
    $stacked = Join-Path $dir "折线空值-$group.pptx"
    Copy-Item -LiteralPath $author.saved -Destination $stacked
    $zip = [IO.Compression.ZipFile]::Open($stacked,[IO.Compression.ZipArchiveMode]::Update)
    try {
        $entry = $zip.GetEntry($chartPath)
        $reader = [IO.StreamReader]::new($entry.Open())
        try { $xml = [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
        $xml.SelectSingleNode("//*[local-name()='grouping']").SetAttribute('val',$group)
        $entry.Delete()
        $writer = [IO.StreamWriter]::new($zip.CreateEntry($chartPath).Open())
        try { $writer.Write($xml.OuterXml) } finally { $writer.Dispose() }
    } finally { $zip.Dispose() }
    node (Join-Path $PSScriptRoot 'verify-ui.cjs') $stacked $dir $edge 'chart-stacked-line-layout'
    if ($LASTEXITCODE) { throw "堆积折线空值 $group 验收失败" }
}
[pscustomobject]@{ Saved=$edited.saved; Canvas=$edited.canvas; PowerPoint=$image } | ConvertTo-Json -Compress
