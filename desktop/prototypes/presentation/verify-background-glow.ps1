param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [switch]$Shadow,
    [switch]$PresetShadow,
    [switch]$DoublePresetShadow
)

$ErrorActionPreference = 'Stop'
if (@($Shadow, $PresetShadow, $DoublePresetShadow).Where({ $_ }).Count -gt 1) { throw 'Use one background shadow variant per run' }
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir 'background-glow.pptx'
$count = if ($DoublePresetShadow) { 7 } elseif ($PresetShadow) { 12 } elseif ($Shadow) { 8 } else { 4 }
$mode = if ($DoublePresetShadow) { 'background-double-shadow' } elseif ($PresetShadow) { 'background-preset-shadow' } elseif ($Shadow) { 'background-outer-shadow' } else { 'background-glow' }
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
Add-Type -AssemblyName System.Drawing
if ($Shadow) {
    $picture = Join-Path $dir 'translucent.png'
    $bitmap = [Drawing.Bitmap]::new(160, 90)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $brush = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(140, 120, 164, 230))
    try {
        $graphics.Clear([Drawing.Color]::FromArgb(255, 185, 119, 73))
        $graphics.CompositingMode = [Drawing.Drawing2D.CompositingMode]::SourceCopy
        $graphics.FillRectangle($brush, 0, 0, 80, 90)
        $bitmap.Save($picture, [Drawing.Imaging.ImageFormat]::Png)
    } finally { $brush.Dispose(); $graphics.Dispose(); $bitmap.Dispose() }
}
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    foreach ($index in 1..$count) {
        $slide = $deck.Slides.Add($index, 12)
        $slide.FollowMasterBackground = 0
        $slide.Background.Fill.Solid()
        $slide.Background.Fill.ForeColor.RGB = 0xE4B08A
        if ($Shadow -and $index -eq 8) { $slide.Background.Fill.UserPicture($picture) }
        $shape = $slide.Shapes.AddShape(1, 200, 200, 120, 70)
        $shape.Fill.ForeColor.RGB = 0x7841AB
        $shape.Line.Visible = 0
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }

$archive = [IO.Compression.ZipFile]::Open($source, [IO.Compression.ZipArchiveMode]::Update)
try {
    foreach ($index in 1..$count) {
        $name = "ppt/slides/slide$index.xml"
        $entry = $archive.GetEntry($name)
        $reader = [IO.StreamReader]::new($entry.Open())
        try { $xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        if ($index -le 2 -or $index -in 5,6) {
            $xml = $xml.Replace('<a:srgbClr val="8AB0E4"/>', '<a:srgbClr val="8AB0E4"><a:alpha val="50000"/></a:srgbClr>')
        }
        if ($DoublePresetShadow) {
            $dark = '<a:srgbClr val="183065"><a:alpha val="70000"/></a:srgbClr>'
            $light = '<a:srgbClr val="7E96CB"><a:alpha val="70000"/></a:srgbClr>'
            $effect = switch ($index) {
                2 { '<a:prstShdw prst="shdw13" dist="762000" dir="0">' + $dark + '</a:prstShdw>' }
                3 { '<a:prstShdw prst="shdw17" dist="762000" dir="0">' + $dark + '</a:prstShdw>' }
                4 { '<a:prstShdw prst="shdw18" dist="762000" dir="0">' + $dark + '</a:prstShdw>' }
                5 { '<a:outerShdw dist="762000" dir="0">' + $dark + '</a:outerShdw>' }
                6 { '<a:outerShdw dist="1524000" dir="0">' + $light + '</a:outerShdw>' }
                7 { '<a:outerShdw dist="762000" dir="10800000">' + $light + '</a:outerShdw>' }
                default { '' }
            }
            $fill = '<a:solidFill><a:srgbClr val="407090"><a:alpha val="50000"/></a:srgbClr></a:solidFill>'
            $pattern = [regex]::new('<p:bg(?:\s[^>]*)?>.*?</p:bg>', [Text.RegularExpressions.RegexOptions]::Singleline)
            $xml = $pattern.Replace($xml, ("<p:bg><p:bgPr>$fill<a:effectLst>$effect</a:effectLst></p:bgPr></p:bg>"), 1)
        } elseif ($PresetShadow) {
            $gradient = '<a:gradFill rotWithShape="1"><a:gsLst><a:gs pos="0"><a:srgbClr val="194AAF"><a:alpha val="15000"/></a:srgbClr></a:gs><a:gs pos="100000"><a:srgbClr val="179E8F"><a:alpha val="45000"/></a:srgbClr></a:gs></a:gsLst><a:lin ang="0" scaled="0"/></a:gradFill>'
            $color = '<a:srgbClr val="D22739"><a:alpha val="70000"/></a:srgbClr>'
            $effect = switch ($index) {
                { $_ -in 2,11 } { '<a:prstShdw prst="shdw1" dist="762000" dir="0">' + $color + '</a:prstShdw>' }
                3 { '<a:outerShdw blurRad="0" dist="762000" dir="0">' + $color + '</a:outerShdw>' }
                4 { '<a:prstShdw prst="shdw9" dist="762000" dir="3600000">' + $color + '</a:prstShdw>' }
                5 { '<a:outerShdw blurRad="0" dist="762000" dir="3600000" sx="75000" sy="75000" algn="tl">' + $color + '</a:outerShdw>' }
                { $_ -in 6,12 } { '<a:prstShdw prst="shdw10" dist="762000" dir="10800000">' + $color + '</a:prstShdw>' }
                7 { '<a:outerShdw blurRad="0" dist="762000" dir="10800000" sx="125000" sy="125000" algn="br">' + $color + '</a:outerShdw>' }
                default { '' }
            }
            $effects = if ($index -in 11,12) { '<a:effectDag type="tree" name="Preset">' + $effect + '</a:effectDag>' }
                else { '<a:effectLst>' + $effect + '</a:effectLst>' }
            $pattern = [regex]::new('<a:solidFill><a:srgbClr val="8AB0E4"(?:/>|><a:alpha val="50000"/></a:srgbClr>)</a:solidFill><a:effectLst/>')
            $xml = $pattern.Replace($xml, ($gradient + $effects), 1)
        } elseif ($Shadow) {
            if ($index -eq 7) {
                $gradient = '<a:gradFill><a:gsLst><a:gs pos="0"><a:srgbClr val="8AB0E4"><a:alpha val="35000"/></a:srgbClr></a:gs><a:gs pos="100000"><a:srgbClr val="D57B48"><a:alpha val="85000"/></a:srgbClr></a:gs></a:gsLst><a:lin ang="0" scaled="0"/></a:gradFill>'
                $xml = $xml.Replace('<a:solidFill><a:srgbClr val="8AB0E4"/></a:solidFill><a:effectLst/>', "$gradient<a:effectLst/>")
            }
            $transform = switch ($index) {
                1 { 'blurRad="152400" dist="457200" dir="2700000" algn="ctr"' }
                2 { 'blurRad="0" dist="304800" dir="13500000"' }
                3 { 'blurRad="152400" dist="457200" dir="2700000" algn="ctr"' }
                4 { 'blurRad="152400" dist="457200" dir="2700000" algn="ctr"' }
                5 { 'blurRad="0" dist="0" dir="0" sx="75000" sy="70000" algn="br"' }
                6 { 'blurRad="0" dist="0" dir="0" kx="900000" ky="-600000" algn="tl"' }
                7 { 'blurRad="152400" dist="457200" dir="2700000" algn="ctr"' }
                8 { 'blurRad="152400" dist="457200" dir="2700000" algn="ctr"' }
            }
            $shadowEffect = "<a:outerShdw $transform rotWithShape=`"0`"><a:srgbClr val=`"5424CC`"><a:alpha val=`"80000`"/></a:srgbClr></a:outerShdw>"
            $soft = if ($index -in 3,4) { '<a:softEdge rad="304800"/>' } else { '' }
            $blur = if ($index -eq 4) { '<a:blur rad="114300"/>' } else { '' }
            $xml = $xml.Replace('<a:effectLst/></p:bgPr>', "<a:effectLst>$blur$shadowEffect$soft</a:effectLst></p:bgPr>")
        } elseif ($index -ge 2) {
            $glow = '<a:glow rad="304800"><a:srgbClr val="EC0F33"><a:alpha val="80000"/></a:srgbClr></a:glow>'
            $soft = if ($index -ge 3) { '<a:softEdge rad="304800"/>' } else { '' }
            $blur = if ($index -eq 4) { '<a:blur rad="114300"/>' } else { '' }
            $xml = $xml.Replace('<a:effectLst/></p:bgPr>', "<a:effectLst>$blur$glow$soft</a:effectLst></p:bgPr>")
        }
        $entry.Delete()
        $target = $archive.CreateEntry($name)
        $writer = [IO.StreamWriter]::new($target.Open(), [Text.UTF8Encoding]::new($false))
        try { $writer.Write($xml) } finally { $writer.Dispose() }
    }
} finally { $archive.Dispose() }

$hash = (Get-FileHash -LiteralPath $source).Hash
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
if ($LASTEXITCODE) { throw 'Background effect editing regression failed' }
$report = $result | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw 'Original file changed' }
$native = $app.Presentations.Open($source, -1, 0, 0)
try {
    $indices = if ($PresetShadow) { 2..7 } else { 1..$count }
    $metrics = foreach ($index in $indices) {
        $pictureIndex = if ($PresetShadow) { $index } else { $index - 1 }
        $canvas = [Drawing.Bitmap]::new($report.pictures[$pictureIndex])
        try {
            $path = Join-Path $dir "powerpoint-$index.png"
            $native.Slides.Item($index).Export($path, 'PNG', $canvas.Width, $canvas.Height)
            $reference = [Drawing.Bitmap]::new($path)
            try {
                $deltas = foreach ($sx in @(0.001, 0.003, 0.007, 0.015, 0.025, 0.04, 0.18, 0.32, 0.94, 0.99, 0.998)) {
                    foreach ($sy in @(0.001, 0.004, 0.012, 0.026, 0.046, 0.067, 0.25, 0.42, 0.91, 0.98, 0.998)) {
                        $x = [Math]::Floor($sx * $canvas.Width)
                        $y = [Math]::Floor($sy * $canvas.Height)
                        $a = $canvas.GetPixel($x, $y)
                        $b = $reference.GetPixel($x, $y)
                        [Math]::Max([Math]::Abs($a.R - $b.R), [Math]::Max([Math]::Abs($a.G - $b.G), [Math]::Abs($a.B - $b.B)))
                    }
                }
                $stats = $deltas | Measure-Object -Average -Maximum
                [pscustomobject]@{ Slide = $index; Maximum = $stats.Maximum; Average = [Math]::Round($stats.Average,2) }
            } finally { $reference.Dispose() }
        } finally { $canvas.Dispose() }
    }
} finally { $native.Close() }
$saved = $app.Presentations.Open($report.saved, -1, 0, 0)
try {
    $savedIndex = if ($DoublePresetShadow) { 2 } elseif ($PresetShadow) { 4 } else { 3 }
    $saved.Slides.Item($savedIndex).Export((Join-Path $dir 'powerpoint-saved.png'), 'PNG', 1280, 720)
} finally { $saved.Close() }
[pscustomobject]@{ Saved = $report.saved; Comparisons = @($metrics) } | ConvertTo-Json -Depth 4 -Compress
if ($metrics | Where-Object { $_.Maximum -gt 25 -or $_.Average -gt 7 }) {
    throw 'Background effect exceeds the PowerPoint sample tolerance'
}
