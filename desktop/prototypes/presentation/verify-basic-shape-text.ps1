param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '基础形状文字.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $page = $deck.Slides.Add(1, 12)
    $page.FollowMasterBackground = 0
    $page.Background.Fill.ForeColor.RGB = 0xFFFFFF
    $types = 9,7,4,11,162
    for ($i = 0; $i -lt $types.Count; $i++) {
        $shape = if ($i -lt 3) {
            $page.Shapes.AddShape($types[$i], 28 + $i * 310, 130, 280, 230)
        } else {
            $page.Shapes.AddShape($types[$i], 28 + ($i - 3) * 310, 385, 280, 125)
        }
        $shape.Fill.ForeColor.RGB = 0xE1C999
        $shape.Line.Visible = 0
        if ($i -eq 1) { $shape.Adjustments.Item(1) = 0.72 }
        if ($i -eq 3) { $shape.Adjustments.Item(1) = 0.32 }
        if ($i -eq 4) {
            $shape.Adjustments.Item(1) = 0.28
            $shape.Adjustments.Item(2) = 0.52
        }
        $layout = $shape.TextFrame2
        $layout.AutoSize = 0
        $layout.WordWrap = -1
        $layout.MarginLeft = 8
        $layout.MarginRight = 13
        $layout.MarginTop = 5
        $layout.MarginBottom = 9
        $layout.VerticalAnchor = @(1,4,3,4,4)[$i]
        $layout.TextRange.Text = 'Status update for the project team'
        $layout.TextRange.Font.Name = 'Arial'
        $layout.TextRange.Font.Size = 18
        $layout.TextRange.Font.Fill.ForeColor.RGB = 0x161616
        $layout.TextRange.ParagraphFormat.Alignment = @(1,2,3,2,2)[$i]
    }
    $page.Export((Join-Path $dir 'reference-1.png'), 'PNG', 1440, 810)
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }

$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge basic-shape-text
if ($LASTEXITCODE) { throw '基础形状文字的画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被改写' }
$result = $result | ConvertFrom-Json
$edited = Join-Path $result.work (Split-Path -Leaf $sample)
$deck = $app.Presentations.Open($edited, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    if ([Math]::Abs($shapes.Item(2).Adjustments.Item(1) - 0.31) -gt 0.00001) {
        throw 'PowerPoint 重开后的三角形顶点位置不一致'
    }
    $diamond = $shapes.Item(3).TextFrame2
    if ($diamond.VerticalAnchor -ne 4 -or $diamond.MarginLeft -ne 8 -or
        $diamond.MarginRight -ne 13 -or $diamond.TextRange.Text -ne 'Status update for the project team') {
        throw 'PowerPoint 重开后的菱形文字、对齐或边距不一致'
    }
    $plus = $shapes.Item(4)
    $corner = $shapes.Item(5)
    if ($plus.AutoShapeType -ne 11 -or [Math]::Abs($plus.Adjustments.Item(1) - 0.39) -gt 0.00001 -or
        $corner.AutoShapeType -ne 162 -or [Math]::Abs($corner.Adjustments.Item(1) - 0.34) -gt 0.00001 -or
        [Math]::Abs($corner.Adjustments.Item(2) - 0.64) -gt 0.00001) {
        throw 'PowerPoint 重开后的十字形或直角形调整值不符'
    }
    $added = $shapes.Item(6)
    if ($added.AutoShapeType -ne 9 -or $added.TextFrame2.TextRange.Text -ne 'Added ellipse') {
        throw 'PowerPoint 重开后的新增椭圆或文字不一致'
    }
    if ($shapes.Item(7).AutoShapeType -ne 162) {
        throw 'PowerPoint 重开后的画布新增直角形不一致'
    }
    Get-Item -LiteralPath $edited
    $result.records | Format-Table name, error
} finally { $deck.Close() }
