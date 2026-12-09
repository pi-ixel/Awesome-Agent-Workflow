param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$SavedPresentation
)

$ErrorActionPreference = 'Stop'
$powerpointWasRunning = [bool](Get-Process -Name POWERPNT -ErrorAction SilentlyContinue)
$dir = (New-Item -ItemType Directory -Path $OutputDirectory -Force).FullName
$app = New-Object -ComObject PowerPoint.Application

function ColorRef([string]$Hex) {
    $red = [Convert]::ToInt32($Hex.Substring(0, 2), 16)
    $green = [Convert]::ToInt32($Hex.Substring(2, 2), 16)
    $blue = [Convert]::ToInt32($Hex.Substring(4, 2), 16)
    return $red + ($green -shl 8) + ($blue -shl 16)
}

try {
    if ($SavedPresentation) {
        $file = (Resolve-Path -LiteralPath $SavedPresentation).Path
        $expected = @('46AD73', $null, 'E14329')
        $prefix = 'saved'
    } else {
        $file = Join-Path $dir 'placeholder-fill.pptx'
        if (Test-Path -LiteralPath $file) { throw "请使用新的输出目录 $dir" }
        $expected = @('AF9BDE', 'AF9BDE', 'AF9BDE')
        $prefix = 'original'
        $deck = $app.Presentations.Add(0)
        try {
            $deck.PageSetup.SlideWidth = 960
            $deck.PageSetup.SlideHeight = 540
            $layout = $deck.SlideMaster.CustomLayouts.Item(2)
            $masterFill = $deck.SlideMaster.Shapes.Title.Fill
            $layoutFill = $layout.Shapes.Title.Fill
            $masterFill.Solid()
            $masterFill.ForeColor.RGB = ColorRef '69BFC2'
            $layoutFill.Solid()
            $layoutFill.ForeColor.RGB = ColorRef 'AF9BDE'
            foreach ($title in 'Inheritance', 'Explicit no fill', 'Explicit color') {
                $slide = $deck.Slides.AddSlide($deck.Slides.Count + 1, $layout)
                $slide.Shapes.Title.TextFrame2.TextRange.Text = $title
            }
            $deck.SaveAs($file, 24)
        } finally { $deck.Close() }
    }
    $hash = (Get-FileHash -LiteralPath $file).Hash
    $deck = $app.Presentations.Open($file, -1, 0, 0)
    try {
        foreach ($index in 1..3) {
            $slide = $deck.Slides.Item($index)
            $fill = $slide.Shapes.Title.Fill
            $color = $expected[$index - 1]
            if ($null -eq $color) {
                if ($fill.Visible) { throw "PowerPoint 第 $index 页应为无填充" }
            } elseif (!$fill.Visible -or $fill.ForeColor.RGB -ne (ColorRef $color)) {
                throw "PowerPoint 第 $index 页填充应为 $color，实际为 $($fill.ForeColor.RGB)"
            }
            $slide.Export((Join-Path $dir "$prefix-$index.png"), 'PNG', 1280, 720)
        }
    } finally { $deck.Close() }
    if ($hash -ne (Get-FileHash -LiteralPath $file).Hash) { throw 'PowerPoint 只读验收改变了输入文件' }
    [pscustomobject]@{ file = $file; colors = $expected; sha256 = $hash } | ConvertTo-Json -Compress
} finally {
    if (!$powerpointWasRunning -and $app.Presentations.Count -eq 0) { $app.Quit() }
}
