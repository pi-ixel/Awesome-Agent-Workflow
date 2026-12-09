param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$OfficeCli
)
$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$office = (Resolve-Path -LiteralPath $OfficeCli).Path
$sample = Join-Path $directory '三形状布局.pptx'
$reference = Join-Path $directory 'OfficeCLI 对照.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    foreach ($box in @(@('矩形甲',75,75,60,50), @('矩形乙',225,195,105,70), @('矩形丙',450,345,90,105))) {
        $shape = $slide.Shapes.AddShape(1, $box[1], $box[2], $box[3], $box[4])
        $shape.Name = $box[0]
        $shape.TextFrame.TextRange.Text = $box[0]
        $shape.Fill.ForeColor.RGB = 0xDAD3B8
        $shape.TextFrame.TextRange.Font.Color.RGB = 0x252525
    }
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
Copy-Item -LiteralPath $sample -Destination $reference
foreach ($operation in 'align=top', 'distribute=horizontal', 'align=slide-middle') {
    & $office set $reference '/slide[1]' --prop $operation | Out-Null
    if ($LASTEXITCODE) { throw "OfficeCLI 对照失败 $operation" }
}
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $directory $edge arrange
if ($LASTEXITCODE) { throw '画布对齐和分布验收失败' }
$result = $result | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '原文件发生变化' }
function Read-Positions([string]$file) {
    $document = $app.Presentations.Open($file, -1, 0, 0)
    try {
        foreach ($shape in $document.Slides.Item(1).Shapes) {
            [pscustomobject]@{ Name = $shape.Name; X = $shape.Left; Y = $shape.Top; Width = $shape.Width; Height = $shape.Height }
        }
    } finally { $document.Close() }
}
$expected = @(Read-Positions $reference)
$actual = @(Read-Positions $result.saved)
if ($expected.Count -ne 3 -or $actual.Count -ne 3) { throw '重开后对象数量发生变化' }
for ($index = 0; $index -lt $expected.Count; $index++) {
    if ($actual[$index].Name -ne $expected[$index].Name) { throw '叠放顺序发生变化' }
    foreach ($key in 'X', 'Y', 'Width', 'Height') {
        if ([Math]::Abs($expected[$index].$key - $actual[$index].$key) -gt 0.001) {
            throw "与 OfficeCLI 的原生坐标不符 $($actual[$index].Name) $key"
        }
    }
}
$result | ConvertTo-Json -Compress
