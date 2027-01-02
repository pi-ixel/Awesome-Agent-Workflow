param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '对数数值轴.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $types = 51, 65, 1
    for ($index = 0; $index -lt $types.Count; $index++) {
        $slide = $deck.Slides.Add($index + 1, 12)
        $chart = $slide.Shapes.AddChart($types[$index], 64, 54, 620, 380).Chart
        $axis = $chart.Axes(2)
        if ($index -eq 1) {
            $axis.MinimumScale = 0
            $axis.MaximumScale = 10
        } else {
            $axis.ScaleType = -4133
            $axis.LogBase = 10
            $axis.MinimumScale = 1
            $axis.MaximumScale = 100
        }
    }
    $null = $deck.Slides.Add(4, 12)
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $source).Hash
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-log-axis'
if ($LASTEXITCODE) { throw '图表对数数值轴画布验收失败' }
$result = $result | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件被修改' }
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    foreach ($number in 1..4) {
        $slide = $deck.Slides.Item($number)
        $chart = $slide.Shapes.Item(1).Chart
        $axis = $chart.Axes(2)
        $max = if ($number -eq 3) { 100 } else { 8 }
        $reversed = $number -eq 2
        if ($axis.MinimumScale -ne 1 -or $axis.MaximumScale -ne $max -or
            [bool]$axis.ReversePlotOrder -ne $reversed) {
            throw "PowerPoint 重开后第 $number 页的数值范围或方向不符"
        }
        if ($number -eq 3) {
            if ($axis.ScaleType -ne -4132) { throw '未恢复线性数值轴' }
        } elseif ($axis.ScaleType -ne -4133 -or $axis.LogBase -ne 2) {
            throw "PowerPoint 重开后第 $number 页的对数刻度不符"
        }
        if ($number -eq 4) {
            $values = $chart.SeriesCollection(1).Values
            if (($values -join ',') -ne '1,0,-4,4,8') {
                throw "保存改动了零值或负值：$values"
            }
        }
        $slide.Export((Join-Path $dir "PowerPoint-$number.png"), 'PNG', 960, 540)
    }
} finally { $deck.Close() }
Add-Type -AssemblyName System.Drawing
$render = [Drawing.Bitmap]::new((Join-Path $dir 'PowerPoint-4.png'))
try {
    $bands = @()
    $peak = 0
    for ($y = 0; $y -lt $render.Height; $y++) {
        $blue = 0
        for ($x = 0; $x -lt $render.Width; $x++) {
            $pixel = $render.GetPixel($x, $y)
            if ($pixel.B -gt 120 -and $pixel.B -gt $pixel.G + 20 -and $pixel.G -gt $pixel.R + 20) { $blue++ }
        }
        if ($blue -gt 100) {
            $peak = [Math]::Max($peak, $blue)
        } elseif ($peak) {
            $bands += $peak
            $peak = 0
        }
    }
    if ($bands.Count -ne 2 -or [Math]::Abs($bands[1] / $bands[0] - 2/3) -gt 0.02) {
        throw "PowerPoint 绘制的对数条形比例不符：$bands"
    }
} finally { $render.Dispose() }
$before = [IO.Compression.ZipFile]::OpenRead($source)
$after = [IO.Compression.ZipFile]::OpenRead($result.saved)
try {
    foreach ($entry in $before.Entries) {
        if ($entry.FullName -notmatch '^ppt/embeddings/') { continue }
        $next = $after.GetEntry($entry.FullName)
        if (!$next -or $next.Length -ne $entry.Length -or $next.Crc32 -ne $entry.Crc32) {
            throw "对数轴编辑改动了已有工作簿：$($entry.FullName)"
        }
    }
} finally {
    $after.Dispose()
    $before.Dispose()
}
[pscustomobject]@{ Saved = $result.saved; Images = $dir } | ConvertTo-Json -Compress
