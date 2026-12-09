param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$OfficeCli
)
$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$office = (Resolve-Path -LiteralPath $OfficeCli).Path
$sample = Join-Path $directory '重叠形状.pptx'
$reference = Join-Path $directory 'OfficeCLI 对照.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
$ids = @()
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $boxes = @(
        @('图形甲', 40, 60, 200, 140, 0x2920DB),
        @('图形乙', 85, 95, 210, 150, 0x47972B),
        @('图形丙', 130, 130, 230, 160, 0xC25328)
    )
    foreach ($box in $boxes) {
        $shape = $slide.Shapes.AddShape(1, $box[1], $box[2], $box[3], $box[4])
        $shape.Name = $box[0]
        $shape.Line.Visible = 0
        $shape.Fill.ForeColor.RGB = $box[5]
        $ids += $shape.Id
    }
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
Copy-Item -LiteralPath $sample -Destination $reference
foreach ($operation in @(@($ids[1], 'forward'), @($ids[1], 'backward'), @($ids[2], 'back'), @($ids[0], '3'))) {
    & $office set $reference "/slide[1]/shape[@id=$($operation[0])]" --prop "zorder=$($operation[1])" | Out-Null
    if ($LASTEXITCODE) { throw "OfficeCLI 对照失败 $operation" }
}
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $directory $edge zorder
if ($LASTEXITCODE) { throw '原型叠放顺序验收失败' }
$result = $result | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '原文件发生变化' }
function Read-Stack([string]$file) {
    $document = $app.Presentations.Open($file, -1, 0, 0)
    try {
        foreach ($shape in $document.Slides.Item(1).Shapes) {
            [pscustomobject]@{
                Id = $shape.Id
                Name = $shape.Name
                Bounds = @($shape.Left, $shape.Top, $shape.Width, $shape.Height)
                ZOrder = $shape.ZOrderPosition
            }
        }
    } finally { $document.Close() }
}
$original = @(Read-Stack $sample)
$expected = @(Read-Stack $reference)
$actual = @(Read-Stack $result.saved)
if (($actual | ConvertTo-Json -Compress) -cne ($expected | ConvertTo-Json -Compress)) {
    throw 'PowerPoint 重开后叠放、对象 ID 或尺寸与 OfficeCLI 对照不一致'
}
if (($actual.Id -join ',') -ne ($ids[2], $ids[1], $ids[0] -join ',') -or
    ($original.Id -join ',') -ne ($ids -join ',')) {
    throw '实际对象顺序不符'
}
$result | ConvertTo-Json -Compress
