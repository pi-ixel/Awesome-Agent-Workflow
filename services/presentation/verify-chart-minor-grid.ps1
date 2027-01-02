param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '图表次网格线.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $types = 51, 57, 65, -4151
    for ($index = 0; $index -lt $types.Count; $index++) {
        $slide = $deck.Slides.Add($index + 1, 12)
        $chart = $slide.Shapes.AddChart($types[$index], 64, 54, 620, 380).Chart
        $axis = $chart.Axes(2)
        $axis.MinimumScale = 1
        $axis.MaximumScale = 10
        $axis.MajorUnit = 3
        $axis.MinorUnit = 1
        $axis.HasMinorGridlines = $index -ne 1
        if ($index -eq 0) {
            $axis.MinorGridlines.Format.Line.ForeColor.RGB = 255
            $axis.MinorGridlines.Format.Line.Weight = 1.5
            $axis.MinorGridlines.Format.Line.DashStyle = 4
            $axis.MinorGridlines.Format.Line.Transparency = .2
            $axis.MajorGridlines.Format.Line.ForeColor.RGB = 16711680
        }
        if ($index -eq 2) {
            $axis.ScaleType = -4133
            $axis.LogBase = 10
            $axis.MaximumScale = 100
            $axis.MinorUnitIsAuto = $true
        }
    }
    $null = $deck.Slides.Add(5, 12)
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }

$hash = (Get-FileHash -LiteralPath $source).Hash
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-minor-grid
if ($LASTEXITCODE) { throw '次网格线画布验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件被修改' }
$saved = ($result | ConvertFrom-Json).saved
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    foreach ($number in 1..5) {
        $slide = $deck.Slides.Item($number)
        $axis = $slide.Shapes.Item(1).Chart.Axes(2)
        if (!$axis.HasMinorGridlines -or $axis.MinimumScale -ne 1 -or
            [bool]$axis.ReversePlotOrder -ne ($number -eq 2)) {
            throw "PowerPoint 第 $number 页数值轴读回不符"
        }
        if ($number -le 2 -and ([bool]$axis.MinorUnitIsAuto -or $axis.MinorUnit -ne 1.5)) {
            throw "PowerPoint 第 $number 页手动次刻度读回不符"
        }
        if ($number -eq 3 -and ($axis.ScaleType -ne -4133 -or $axis.LogBase -ne 10)) {
            throw 'PowerPoint 对数次网格读回不符'
        }
        if ($number -eq 4 -and $axis.MinorUnit -ne 1) { throw '雷达图原次刻度发生变化' }
        if ($number -eq 5 -and (!$axis.MinorUnitIsAuto -or [Math]::Abs($axis.MinorUnit - .6) -gt .0001)) {
            throw '面积图未保留自动次刻度'
        }
        if ($number -eq 1) {
            $stroke = $axis.MinorGridlines.Format.Line
            if ($stroke.ForeColor.RGB -ne 255 -or $stroke.Weight -ne 1.5 -or
                $stroke.DashStyle -ne 4 -or [Math]::Abs($stroke.Transparency - .2) -gt .001 -or
                $axis.MajorGridlines.Format.Line.ForeColor.RGB -ne 0xDC3524 -or
                $axis.MajorGridlines.Format.Line.Weight -ne 1.25 -or
                $axis.MajorGridlines.Format.Line.DashStyle -ne 4) {
                throw '编辑间隔时网格线的颜色、宽度、线型或透明度发生变化'
            }
        }
        if ($number -eq 2) {
            $stroke = $axis.MinorGridlines.Format.Line
            if ($stroke.ForeColor.RGB -ne 0x52681D -or $stroke.Weight -ne .75 -or $stroke.DashStyle -ne 5) {
                throw '条形图未保留 CLI 编辑的次网格线'
            }
        }
        if ($number -eq 5 -and $axis.MajorGridlines.Format.Line.DashStyle -ne 2) {
            throw '面积图未保留插入时设置的主网格线'
        }
        $slide.Export((Join-Path $dir "PowerPoint-$number.png"), 'PNG', 960, 540)
    }
} finally { $deck.Close() }

# 从原生网格线的栅格位置读取相邻主次线距离，消除图表绘图区大小差异。
Add-Type -AssemblyName System.Drawing
$image = [Drawing.Bitmap]::new((Join-Path $dir 'PowerPoint-1.png'))
try {
    $bands = @{Major=@();Minor=@()}
    for ($y = 60; $y -lt 435; $y++) {
        $red = 0
        $blue = 0
        for ($x = 85; $x -lt 650; $x++) {
            $pixel = $image.GetPixel($x, $y)
            if ($pixel.R -gt 180 -and $pixel.G -lt 110 -and $pixel.B -lt 110) { $red++ }
            if ($pixel.B -gt 180 -and $pixel.G -lt 110 -and $pixel.R -lt 110) { $blue++ }
        }
        if ($red -gt 80 -and (!$bands.Minor.Count -or $y -gt $bands.Minor[-1] + 2)) { $bands.Minor += $y }
        if ($blue -gt 80 -and (!$bands.Major.Count -or $y -gt $bands.Major[-1] + 2)) { $bands.Major += $y }
    }
    if ($bands.Minor.Count -ne 3 -or $bands.Major.Count -lt 3) {
        throw "原生主次网格线数量不符：$($bands | ConvertTo-Json -Compress)"
    }
    foreach ($i in 0..1) {
        if ([Math]::Abs($bands.Minor[$i] - ($bands.Major[$i] + $bands.Major[$i + 1]) / 2) -gt 2) {
            throw '原生次网格线未落在相邻主网格线正中'
        }
    }
} finally { $image.Dispose() }

$before = [IO.Compression.ZipFile]::OpenRead($source)
$after = [IO.Compression.ZipFile]::OpenRead($saved)
try {
    foreach ($entry in $before.Entries) {
        if ($entry.FullName -notmatch '^ppt/embeddings/') { continue }
        $next = $after.GetEntry($entry.FullName)
        if (!$next -or $next.Crc32 -ne $entry.Crc32 -or $next.Length -ne $entry.Length) {
            throw "修改了原有工作簿：$($entry.FullName)"
        }
    }
} finally { $before.Dispose(); $after.Dispose() }
@{Saved=$saved; PowerPointImages=$dir; Charts=5} | ConvertTo-Json -Compress
