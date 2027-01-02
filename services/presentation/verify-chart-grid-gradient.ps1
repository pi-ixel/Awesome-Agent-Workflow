param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [ValidateSet('Linear', 'Path', 'Tiled', 'Diagonal')][string]$Kind = 'Linear'
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '网格线渐变.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $types = 51, 57, -4151
    for ($i = 0; $i -lt $types.Count; $i++) {
        $slide = $deck.Slides.Add($i + 1, 12)
        $axis = $slide.Shapes.AddChart($types[$i], 64, 54, 620, 380).Chart.Axes(2)
        $axis.MinimumScale = 1
        $axis.MaximumScale = 10
        $axis.MajorUnit = 3
        if ($i -eq 0) {
            $axis.MinorUnit = 1
            $axis.HasMinorGridlines = $true
        }
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }

# PowerPoint's COM API cannot author gradient strokes on every chart gridline.
# Apply the DrawingML paint to the value axis of each PowerPoint-authored chart.
$zip = [IO.Compression.ZipFile]::Open($source, 'Update')
$native = @{}
try {
    foreach ($i in 1..3) {
        $tag = if ($i -eq 1) { 'minorGridlines' } else { 'majorGridlines' }
        $angle = if ($i -eq 1) { 5400000 } else { 0 }
        $fill = '<a:lin ang="{0}" scaled="0"/>' -f $angle
        if ($Kind -eq 'Path') {
            $path = @('rect', 'circle', 'shape')[$i - 1]
            $fill = '<a:path path="{0}"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path>' -f $path
        } elseif ($Kind -eq 'Tiled') {
            $fill = switch ($i) {
                1 { '<a:lin ang="0" scaled="0"/><a:tileRect l="25000" r="25000"/>' }
                2 { '<a:path path="rect"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path><a:tileRect t="25000" b="25000"/>' }
                3 { '<a:path path="shape"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path>' }
            }
        } elseif ($Kind -eq 'Diagonal') {
            $angle = @(2700000, 8100000, 17100000)[$i - 1]
            $fill = '<a:lin ang="{0}" scaled="0"/><a:tileRect l="18000" t="12000" r="11000" b="13000"/>' -f $angle
        }
        $attributes = if ($Kind -eq 'Diagonal') { ' rotWithShape="0"' } else { '' }
        $paint = '<a:gradFill{0}><a:gsLst><a:gs pos="0"><a:srgbClr val="FF0000"/></a:gs><a:gs pos="100000"><a:srgbClr val="0000FF"/></a:gs></a:gsLst>{1}</a:gradFill>' -f $attributes, $fill
        $part = "ppt/charts/chart$i.xml"
        $entry = $zip.GetEntry($part)
        $reader = [IO.StreamReader]::new($entry.Open())
        try { $xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $axis = [regex]::Match($xml, '<c:valAx\b.*?</c:valAx>')
        $grid = [regex]::Match($axis.Value, "<c:$tag\b(?:[^>]*/>|[^>]*>.*?</c:$tag>)")
        if (!$grid.Success) { throw "第 $i 张图表缺少数值轴网格线" }
        $value = "<c:${tag}><c:spPr><a:ln w=`"38100`">$paint</a:ln></c:spPr></c:${tag}>"
        $xml = $xml.Remove($axis.Index + $grid.Index, $grid.Length).Insert($axis.Index + $grid.Index, $value)
        $native[$part] = if ($i -eq 1) { $value.Replace('w="38100"', 'w="50800"') } else { $value }
        $entry.Delete()
        $writer = [IO.StreamWriter]::new($zip.CreateEntry($part).Open())
        try { $writer.Write($xml) } finally { $writer.Dispose() }
    }
} finally { $zip.Dispose() }

$hash = (Get-FileHash -LiteralPath $source).Hash
$mode = if ($Kind -eq 'Linear') { 'chart-grid-gradient' } else { 'chart-grid-pattern' }
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode $Kind
if ($LASTEXITCODE) { throw '网格线渐变画布验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$saved = $result.saved
$zip = [IO.Compression.ZipFile]::OpenRead($saved)
try {
    foreach ($part in $native.Keys) {
        $reader = [IO.StreamReader]::new($zip.GetEntry($part).Open())
        try {
            if (!$reader.ReadToEnd().Contains($native[$part])) { throw "$part 的渐变线条被改写" }
        } finally { $reader.Dispose() }
    }
} finally { $zip.Dispose() }
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    $axis = $deck.Slides.Item(1).Shapes.Item(1).Chart.Axes(2)
    if ($axis.MinorUnit -ne 1.5 -or $axis.MinorGridlines.Format.Line.Weight -ne 4) {
        throw 'PowerPoint 未读回新的次刻度和渐变网格线宽度'
    }
    foreach ($i in 1..3) { $deck.Slides.Item($i).Export((Join-Path $dir "PowerPoint-$i.png"), 'PNG', 960, 540) }
} finally { $deck.Close() }

Add-Type -AssemblyName System.Drawing
function Get-GridPatternSamples([string]$Path, [switch]$Vertical) {
    $image = [Drawing.Bitmap]::new($Path)
    try {
        $band = @()
        $length = if ($Vertical) { $image.Height } else { $image.Width }
        $breadth = if ($Vertical) { $image.Width } else { $image.Height }
        $bandStart = if ($Vertical) { .5 } else { .15 }
        $bandEnd = if ($Vertical) { .68 } else { .60 }
        $traceEnd = if ($Vertical) { .82 } else { .64 }
        for ($y = [int]($breadth * $bandStart); $y -lt [int]($breadth * $bandEnd); $y++) {
            $start = $length
            $end = -1
            $red = 0
            $blue = 0
            for ($x = [int]($length * .07); $x -lt [int]($length * $traceEnd); $x++) {
                $pixel = if ($Vertical) { $image.GetPixel($y, $x) } else { $image.GetPixel($x, $y) }
                if ($pixel.G -gt 20 -or ($pixel.R -lt 130 -and $pixel.B -lt 130)) { continue }
                $start = [Math]::Min($start, $x)
                $end = $x
                $red = [Math]::Max($red, $pixel.R)
                $blue = [Math]::Max($blue, $pixel.B)
            }
            if (($Kind -ne 'Diagonal' -and ($red -lt 230 -or $blue -lt 230)) -or $end - $start -lt $length * .3) {
                if ($band.Count) { break }
                continue
            }
            $band += @{Start=$start; End=$end; Row=$y}
        }
        if ($band.Count) {
            $center = $band[[int][Math]::Floor($band.Count / 2)]
            return @(.05, .25, .50, .75, .95) | ForEach-Object {
                $offset = [int]($center.Start + $_ * ($center.End - $center.Start))
                if ($Vertical) { $image.GetPixel($center.Row, $offset) } else { $image.GetPixel($offset, $center.Row) }
            }
        }
        throw "截图中找不到可采样的渐变网格线：$Path"
    } finally { $image.Dispose() }
}
function Get-RadarGridColors([string]$Path) {
    $image = [Drawing.Bitmap]::new($Path)
    try {
        # The PowerPoint fixture has three categories. The longest horizontal stroke
        # is the outer ring's bottom edge, clear of the default series markers.
        $edge = @{ Count = 0 }
        for ($y = [int]($image.Height * .5); $y -lt [int]($image.Height * .8); $y++) {
            $first = $image.Width
            $last = -1
            $count = 0
            for ($x = [int]($image.Width * .12); $x -lt [int]($image.Width * .6); $x++) {
                $pixel = $image.GetPixel($x, $y)
                if ($pixel.G -ge 10 -or ($pixel.R + $pixel.B) -le 190) { continue }
                $first = [Math]::Min($first, $x)
                $last = $x
                $count++
            }
            if ($count -gt $edge.Count) { $edge = @{ Count = $count; Start = $first; End = $last; Row = $y } }
        }
        if ($edge.Count -lt $image.Width * .12) { throw "截图中找不到雷达外圈渐变：$Path" }
        foreach ($ratio in .07, .18, .3, .42, .5, .58, .7, .82, .93) {
            $center = [int]($edge.Start + $ratio * ($edge.End - $edge.Start))
            $colors = @(for ($dy = -1; $dy -le 1; $dy++) {
                for ($dx = -3; $dx -le 3; $dx++) {
                    $pixel = $image.GetPixel($center + $dx, $edge.Row + $dy)
                    if ($pixel.G -lt 10 -and ($pixel.R + $pixel.B) -gt 190) { $pixel }
                }
            })
            if (!$colors.Count) { throw "雷达外圈在 $ratio 处没有可采样的颜色：$Path" }
            $median = [int][Math]::Floor($colors.Count / 2)
            $red = ($colors.R | Sort-Object)[$median]
            $blue = ($colors.B | Sort-Object)[$median]
            @{ R = $red; B = $blue }
        }
    } finally { $image.Dispose() }
}
if ($Kind -ne 'Linear') {
    $pages = if ($Kind -eq 'Diagonal') { @(1,2) } else { @(1) }
    $differences = foreach ($page in $pages) {
        $nativeColors = @(Get-GridPatternSamples (Join-Path $dir "PowerPoint-$page.png") -Vertical:($page -eq 2))
        $editorColors = @(Get-GridPatternSamples (Join-Path $result.screenshots "网格线渐变-$page.png") -Vertical:($page -eq 2))
        $maxDelta = 0
        foreach ($index in 0..4) {
            foreach ($channel in @('R', 'G', 'B')) {
                $maxDelta = [Math]::Max($maxDelta, [Math]::Abs($nativeColors[$index].$channel - $editorColors[$index].$channel))
            }
        }
        if ($maxDelta -gt 21) { throw "第 $page 页渐变网格取色偏差超过 21：$maxDelta" }
        $maxDelta
    }
    $radarDifference = $null
    if ($Kind -in 'Path', 'Tiled') {
        $nativeRadar = @(Get-RadarGridColors (Join-Path $dir 'PowerPoint-3.png'))
        $editorRadar = @(Get-RadarGridColors (Join-Path $result.screenshots '网格线渐变-3.png'))
        $radarDifference = 0
        for ($i = 0; $i -lt $nativeRadar.Count; $i++) {
            foreach ($channel in 'R', 'B') {
                $radarDifference = [Math]::Max($radarDifference, [Math]::Abs($nativeRadar[$i][$channel] - $editorRadar[$i][$channel]))
            }
        }
        if ($radarDifference -gt 8) { throw "雷达网格渐变取色偏差超过 8：$radarDifference" }
    }
    @{ Saved=$saved; PrototypeImages=$result.screenshots; PowerPointImages=$dir; Charts=3; Kind=$Kind; MaxColorDifference=($differences | Measure-Object -Maximum).Maximum; ColorDifferences=@($differences); RadarColorDifference=$radarDifference } | ConvertTo-Json -Compress
    return
}
function Get-HorizontalGridColors([string]$Path) {
    $image = [Drawing.Bitmap]::new($Path)
    try {
        $bands = @()
        $band = @()
        $previous = -2
        for ($y = [int]($image.Height * .13); $y -lt [int]($image.Height * .77); $y++) {
            $colors = @{}
            for ($x = [int]($image.Width * .12); $x -lt [int]($image.Width * .58); $x++) {
                $pixel = $image.GetPixel($x, $y)
                if ($pixel.G -gt 20 -or ($pixel.R -lt 150 -and $pixel.B -lt 150)) { continue }
                $key = $pixel.ToArgb()
                $colors[$key]++
            }
            $peak = $colors.GetEnumerator() | Sort-Object Value -Descending | Select-Object -First 1
            if (!$peak -or $peak.Value -lt $image.Width * .08) { continue }
            if ($y -gt $previous + 1 -and $band.Count) {
                $bands += $band[[int][Math]::Floor($band.Count / 2)]
                $band = @()
            }
            $band += [Drawing.Color]::FromArgb($peak.Key)
            $previous = $y
        }
        if ($band.Count) { $bands += $band[[int][Math]::Floor($band.Count / 2)] }
        return $bands
    } finally { $image.Dispose() }
}
$expected = @(Get-HorizontalGridColors (Join-Path $dir 'PowerPoint-1.png'))
$actual = @(Get-HorizontalGridColors (Join-Path $result.screenshots '网格线渐变-1.png'))
if ($expected.Count -ne 3 -or $actual.Count -ne 3) { throw '两个渲染器均应显示三条有色次网格线' }
$maxDifference = 0
foreach ($index in 0..2) {
    foreach ($channel in @('R', 'G', 'B')) {
        $difference = [Math]::Abs($expected[$index].$channel - $actual[$index].$channel)
        $maxDifference = [Math]::Max($maxDifference, $difference)
        if ($index -eq 1 -and $difference -gt 6) { throw "渐变中点颜色偏差超过 6：$difference" }
    }
}
if ($maxDifference -gt 16) { throw "网格线取色与 PowerPoint 的最大通道偏差超过 16：$maxDifference" }
@{ Saved=$saved; PrototypeImages=$result.screenshots; PowerPointImages=$dir; Charts=3; MaxColorDifference=$maxDifference } | ConvertTo-Json -Compress
