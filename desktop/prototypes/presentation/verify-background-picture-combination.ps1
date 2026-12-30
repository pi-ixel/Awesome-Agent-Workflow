param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
if (Get-Process -Name POWERPNT -ErrorAction SilentlyContinue) {
    throw '请在独立的 PowerPoint 实例中运行对照测试'
}
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') '背景组合.pptx' $dir $edge background-picture-combination
if ($LASTEXITCODE) { throw '背景组合交互验收失败' }
$result = $result | ConvertFrom-Json
$original = (Get-FileHash -LiteralPath $result.sample).Hash

Add-Type -AssemblyName System.Drawing
function Get-SeamMask([int]$Pixels, [int]$SlideExtent) {
    $mask = [bool[]]::new($Pixels)
    for ($i = 0; $i -lt $Pixels; $i++) {
        $point = ($i + 0.5) * $SlideExtent / $Pixels
        # 64 像素色块图以 200% 平铺，横纵两个色块的交界每 64 幻灯片像素重复。
        $mask[$i] = [Math]::Abs($point - 64 * [Math]::Round($point / 64)) -le 2
    }
    return ,$mask
}

$powerpoint = New-Object -ComObject PowerPoint.Application
try {
    $deck = $powerpoint.Presentations.Open($result.sample, -1, 0, 0)
    try {
        $measurements = foreach ($index in @(2, 4)) {
            $case = $result.cases[$index - 1]
            $canvas = [Drawing.Bitmap]::new($case.canvas)
            $referenceFile = Join-Path $dir "PowerPoint-$index.png"
            try {
                $deck.Slides.Item($index).Export($referenceFile, 'PNG', $canvas.Width, $canvas.Height)
                $reference = [Drawing.Bitmap]::new($referenceFile)
                try {
                    if ($canvas.Size -ne $reference.Size) { throw '两张对照图的像素尺寸不一致' }
                    $width = [int]($deck.PageSetup.SlideWidth * 4 / 3)
                    $height = [int]($deck.PageSetup.SlideHeight * 4 / 3)
                    $seamX = Get-SeamMask $canvas.Width $width
                    $seamY = Get-SeamMask $canvas.Height $height
                    $sum = 0
                    $max = 0
                    $samples = 0
                    for ($y = 0; $y -lt $canvas.Height; $y++) {
                        for ($x = 0; $x -lt $canvas.Width; $x++) {
                            if (!$seamX[$x] -and !$seamY[$y]) { continue }
                            $a = $canvas.GetPixel($x, $y)
                            $b = $reference.GetPixel($x, $y)
                            $delta = [Math]::Max([Math]::Abs([int]$a.R - $b.R),
                                [Math]::Max([Math]::Abs([int]$a.G - $b.G), [Math]::Abs([int]$a.B - $b.B)))
                            $sum += $delta
                            $max = [Math]::Max($max, $delta)
                            $samples++
                        }
                    }
                    $mean = $sum / $samples
                    $meanLimit = if ($index -eq 2) { 12 } else { 8 }
                    $maxLimit = if ($index -eq 2) { 60 } else { 55 }
                    if ($mean -gt $meanLimit -or $max -gt $maxLimit) {
                        throw "$($case.name)接缝超差：平均 $mean，最大 $max"
                    }
                    [pscustomobject]@{ Case = $case.name; Samples = $samples; Mean = [Math]::Round($mean, 2); Max = $max }
                } finally { $reference.Dispose() }
            } finally { $canvas.Dispose() }
        }
    } finally { $deck.Close() }
} finally { $powerpoint.Quit() }

if ((Get-FileHash -LiteralPath $result.sample).Hash -ne $original) {
    throw 'PowerPoint 对照改写了已保存的测试文稿'
}
[pscustomobject]@{ Sample = $result.sample; Comparisons = $measurements } | ConvertTo-Json -Depth 3 -Compress
