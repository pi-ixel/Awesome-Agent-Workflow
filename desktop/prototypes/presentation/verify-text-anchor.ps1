param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$file = Join-Path $dir '文字纵向对齐.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $shape = $slide.Shapes.AddTextbox(1, 70, 60, 340, 132)
    $shape.TextFrame.AutoSize = 0
    $shape.Height = 132
    $shape.TextFrame.VerticalAnchor = 1
    $shape.TextFrame.TextRange.Text = 'Anchor'
    $shape.TextFrame.TextRange.Font.Size = 24
    $shape.TextFrame.TextRange.Font.Color.RGB = 0x149900
    $grid = $slide.Shapes.AddTable(1, 2, 470, 70, 360, 86).Table
    $cell = $grid.Cell(1, 1).Shape
    $cell.Fill.ForeColor.RGB = 0xFFFFFF
    $cell.TextFrame.TextRange.Text = 'Cell anchor'
    $cell.TextFrame.TextRange.Font.Size = 20
    $cell.TextFrame.TextRange.Font.Color.RGB = 0xA000A0
    $deck.SaveAs($file, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $file).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dir $edge text-anchor
if ($LASTEXITCODE) { throw '原型纵向对齐验收失败' }
if ((Get-FileHash -LiteralPath $file).Hash -ne $hash) { throw '验收原件发生变化' }
$report = $report | ConvertFrom-Json
$saved = $app.Presentations.Open($report.saved, -1, 0, 0)
try {
    $slide = $saved.Slides.Item(1)
    $frame = $slide.Shapes.Item(1).TextFrame
    $grid = $slide.Shapes.Item(2).Table
    $cell = $grid.Cell(2, 1).Shape.TextFrame
    if ($frame.VerticalAnchor -ne 4 -or $frame.TextRange.Text.Trim() -ne 'Anchor' -or
        $grid.Rows.Count -ne 2 -or $cell.VerticalAnchor -ne 3 -or $cell.TextRange.Text.Trim() -ne 'Cell anchor') {
        throw 'PowerPoint 重开后的文字或纵向对齐不符'
    }
    $reference = Join-Path $dir 'PowerPoint 文字纵向对齐.png'
    $slide.Export($reference, 'PNG', 960, 540)
} finally { $saved.Close() }

function Get-TextVerticalBounds([string]$Path) {
    $image = [Drawing.Bitmap]::new($Path)
    try {
        $scale = $image.Width / 960
        $bounds = foreach ($region in @(
            @{ Left = 70; Right = 250; Top = 140; Bottom = 195; Cell = $false },
            @{ Left = 470; Right = 650; Top = 168; Bottom = 235; Cell = $true }
        )) {
            $top = $image.Height
            $bottom = -1
            for ($y = [int]($region.Top * $scale); $y -lt [int]($region.Bottom * $scale); $y++) {
                for ($x = [int]($region.Left * $scale); $x -lt [int]($region.Right * $scale); $x++) {
                    $pixel = $image.GetPixel($x, $y)
                    $ink = if ($region.Cell) {
                        $pixel.R -gt 130 -and $pixel.R -lt 210 -and $pixel.G -lt 55 -and $pixel.B -gt 130 -and $pixel.B -lt 210
                    } else {
                        $pixel.R -lt 30 -and $pixel.G -gt 105 -and $pixel.G -lt 200 -and $pixel.B -lt 60
                    }
                    if ($ink) {
                        $top = [Math]::Min($top, $y)
                        $bottom = $y
                        break
                    }
                }
            }
            if ($bottom -lt 0) { throw '找不到彩色测试文字' }
            [pscustomobject]@{ Top = $top / $scale; Bottom = $bottom / $scale }
        }
        return $bounds
    } finally { $image.Dispose() }
}
$expected = @(Get-TextVerticalBounds $reference)
$actual = @(Get-TextVerticalBounds $report.screenshot)
for ($index = 0; $index -lt 2; $index++) {
    foreach ($edge in @('Top', 'Bottom')) {
        if ([Math]::Abs($expected[$index].$edge - $actual[$index].$edge) -gt 3) {
            throw "第 $($index + 1) 处文字纵向边界与 PowerPoint 偏差超过 3 像素"
        }
    }
}
"文本框底端对齐、单元格居中、插行、撤销和原格式保存通过。截图 $($report.screenshot)"

