param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$file = Join-Path $dir '段落文字方向.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $shape = $slide.Shapes.AddTextbox(1, 80, 65, 460, 150)
    $shape.TextFrame.AutoSize = 0
    $shape.Height = 150
    $body = $shape.TextFrame.TextRange
    $body.Text = "ABC אבג 12:45`rLTR مرحبا 32"
    $body.Font.Name = 'Arial'
    $body.Font.Size = 24
    $body.Paragraphs(1).ParagraphFormat.TextDirection = 2
    $body.Paragraphs(2).ParagraphFormat.TextDirection = 1
    $body.Paragraphs(2).ParagraphFormat.Alignment = 3
    $body.Paragraphs(2).ParagraphFormat.Bullet.Type = 1
    $body.Paragraphs(2).ParagraphFormat.Bullet.Character = 8226
    $format = $shape.TextFrame2.TextRange.Paragraphs(2).ParagraphFormat
    $format.LeftIndent = 16
    $format.RightIndent = 31
    $format.FirstLineIndent = -17
    $grid = $slide.Shapes.AddTable(1, 1, 150, 255, 360, 86).Table
    $target = $grid.Cell(1, 1).Shape.TextFrame.TextRange
    $target.Text = 'REV مرحبا 12:45'
    $target.ParagraphFormat.TextDirection = 2
    $deck.SaveAs($file, 24)
} finally { $deck.Close() }

$hash = (Get-FileHash -LiteralPath $file).Hash
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dir $edge paragraph-direction
if ($LASTEXITCODE) { throw '原型段落文字方向验收失败' }
if ((Get-FileHash -LiteralPath $file).Hash -ne $hash) { throw '验收原件发生变化' }
$result = $result | ConvertFrom-Json
$saved = $app.Presentations.Open($result.saved, -1, 0, 0)
function Get-BulletRightEdge([string]$Path) {
    $image = [Drawing.Bitmap]::new($Path)
    try {
        $scale = $image.Width / 960
        for ($x = [int](540 * $scale); $x -gt [int](510 * $scale); $x--) {
            for ($y = [int](102 * $scale); $y -lt [int](123 * $scale); $y++) {
                $pixel = $image.GetPixel($x, $y)
                if ($pixel.R -lt 110 -and $pixel.G -lt 110 -and $pixel.B -lt 110) {
                    return $x / $scale
                }
            }
        }
        throw "找不到右侧项目符号：$Path"
    } finally { $image.Dispose() }
}
try {
    $slide = $saved.Slides.Item(1)
    $shape = $slide.Shapes.Item(1)
    $body = $shape.TextFrame.TextRange
    $one = $body.Paragraphs(1)
    $two = $body.Paragraphs(2)
    $format = $shape.TextFrame2.TextRange.Paragraphs(2).ParagraphFormat
    $target = $slide.Shapes.Item(2).Table.Cell(1, 1).Shape.TextFrame.TextRange
    if ($one.ParagraphFormat.TextDirection -ne 2 -or $two.ParagraphFormat.TextDirection -ne 2 -or
        $target.ParagraphFormat.TextDirection -ne 1 -or $two.ParagraphFormat.Alignment -ne 3 -or
        $two.ParagraphFormat.Bullet.Character -ne 8226 -or $format.LeftIndent -ne 16 -or
        $format.RightIndent -ne 31 -or $format.FirstLineIndent -ne -17 -or
        $body.Text -ne "ABC אבג 12:45`rLTR مرحبا 32" -or $target.Text -ne 'REV مرحبا 12:45') {
        throw 'PowerPoint 重开的段落方向、文字、项目符号或缩进不一致'
    }
    $order = @(
        @{ Name='latin'; X=$one.Characters(1,3).BoundLeft }
        @{ Name='hebrew'; X=$one.Characters(5,3).BoundLeft }
        @{ Name='clock'; X=$one.Characters(9,5).BoundLeft }
    ) | Sort-Object { $_.X } | ForEach-Object { $_.Name }
    if (($order -join ',') -ne ($result.nativeOrder -join ',')) {
        throw "混排文字视觉顺序不一致。PowerPoint：$order。原型：$($result.nativeOrder)"
    }
    $reference = Join-Path $dir 'PowerPoint 段落文字方向.png'
    $slide.Export($reference, 'PNG', 960, 540)
    $difference = [math]::Abs((Get-BulletRightEdge $reference) - (Get-BulletRightEdge $result.screenshot))
    if ($difference -gt 3) { throw "右侧项目符号与 PowerPoint 相差 $difference 像素" }
    @{ PowerPoint = $reference; Prototype = $result.screenshot; VisualOrder = $order; BulletEdgeDifference = $difference } | ConvertTo-Json -Compress
} finally { $saved.Close() }
