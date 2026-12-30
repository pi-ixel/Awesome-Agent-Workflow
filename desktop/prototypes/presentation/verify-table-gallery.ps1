param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$Edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory -Force).FullName
$file = Join-Path $dir 'gallery.pptx'
$app = New-Object -ComObject PowerPoint.Application
$doc = $app.Presentations.Add(0)
try {
    $doc.PageSetup.SlideWidth = 960
    $doc.PageSetup.SlideHeight = 540
    $slide = $doc.Slides.Add(1,12)
    $table = $slide.Shapes.AddTable(4,4,60,60,600,240).Table
    foreach ($r in 1..4) {
        foreach ($c in 1..4) {
            $table.Cell($r,$c).Shape.TextFrame.TextRange.Text = "R$r C$c"
        }
    }
    [xml]$styles = Get-Content (Join-Path $PSScriptRoot 'src/pptx/table-styles.xml') -Raw -Encoding utf8
    $i = 0
    foreach ($style in $styles.DocumentElement.ChildNodes) {
        $i++
        $table.ApplyStyle($style.styleId, $true)
        $table.FirstRow = -1
        $table.HorizBanding = -1
        $slide.Export((Join-Path $dir "ref-$i.png"), 'PNG', 960, 540)
    }
    if ($i -ne 74) { throw "PowerPoint 样式数量异常 $i" }
    $table.ApplyStyle($styles.DocumentElement.ChildNodes.Item(1).styleId, $true)
    $table.FirstRow = -1
    $table.HorizBanding = -1
    $custom = $table.Cell(4,4)
    $custom.Shape.Fill.Solid()
    $custom.Shape.Fill.ForeColor.RGB = 0x6600FF
    $custom.Borders.Item(3).ForeColor.RGB = 0x6600FF
    $custom.Borders.Item(3).Weight = 3
    $doc.SaveAs($file, 24)
} finally { $doc.Close() }
$run = node (Join-Path $PSScriptRoot 'verify-desktop-editor.cjs') $file $Edge --table-gallery
$run
if ($LASTEXITCODE) { throw '表格图库与 PowerPoint 对照失败' }
$result = $run[-1] | ConvertFrom-Json
# 分别回读另存时和随后保存时的框线，确认连续输入没有丢失。
foreach ($name in 'queue-copy.pptx', 'gallery.pptx') {
    $expected = if ($name -eq 'gallery.pptx') { 0x0E31CA } else { 0x895C00 }
    $doc = $app.Presentations.Open((Join-Path $result.work $name), -1, 0, 0)
    try {
        $table = $doc.Slides.Item(1).Shapes.Item(1).Table
        $line = $table.Cell(1,1).Borders.Item(1)
        if ($line.ForeColor.RGB -ne $expected -or $line.Weight -ne 3 -or
            $table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne 'R2 C2beforeafter!' -or
            $table.Cell(2,3).Shape.TextFrame.TextRange.Text -ne 'R2 C3beforeafter!' -or
            $table.Cell(2,4).Shape.TextFrame.TextRange.Text -ne 'R2 C4firstsecond') {
            throw "$name 在 PowerPoint 中回读的边框或连续输入不符"
        }
    } finally { $doc.Close() }
}
