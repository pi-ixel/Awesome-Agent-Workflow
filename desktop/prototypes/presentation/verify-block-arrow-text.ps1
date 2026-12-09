param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '箭头内文字.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    for ($pageNumber = 1; $pageNumber -le 4; $pageNumber++) {
        $page = $deck.Slides.Add($pageNumber, 12)
        $page.FollowMasterBackground = 0
        $page.Background.Fill.ForeColor.RGB = 0xFFFFFF
        $types = 33,34,35,36,37,38,52,51,50
        for ($i = 0; $i -lt $types.Count; $i++) {
            $width = @(226,226,114,114,226,114,200,188,195)[$i]
            $height = @(92,92,172,172,92,172,90,85,91)[$i]
            $rowTop = @(24,259,437)[[Math]::Floor($i / 3)]
            $shape = $page.Shapes.AddShape($types[$i], 35 + ($i % 3) * 304, $rowTop, $width, $height)
            $shape.Fill.ForeColor.RGB = 0xE1C999
            $shape.Line.Visible = 0
            $shape.Adjustments.Item(1) = 0.62
            if ($shape.Adjustments.Count -eq 2) { $shape.Adjustments.Item(2) = 0.5 }
            $layout = $shape.TextFrame2
            $layout.AutoSize = 0
            $layout.WordWrap = if ($i -eq 5) { 0 } else { -1 }
            $layout.MarginLeft = 8
            $layout.MarginRight = 13
            $layout.MarginTop = 5
            $layout.MarginBottom = 9
            $layout.VerticalAnchor = @(1,3,4)[$i % 3]
            $layout.TextRange.Text = switch ($i) {
                3 { 'Arrow Split' }
                4 { "Morning`rGo" }
                5 { 'Arrow Split' }
                default { 'Arrow' }
            }
            $layout.TextRange.Font.Name = 'Arial'
            $layout.TextRange.Font.Size = 11
            $layout.TextRange.Font.Fill.ForeColor.RGB = 0x161616
            $layout.TextRange.ParagraphFormat.Alignment = @(1,2,3)[$i % 3]
            if (($pageNumber - 1) -band 1) { $shape.Flip(0) }
            if (($pageNumber - 1) -band 2) { $shape.Flip(1) }
        }
        $variants = @(
            @{Type=39; Left=294; Top=127; Width=114; Height=119; Text='Quad'},
            @{Type=40; Left=479; Top=131; Width=112; Height=113; Text='Three'},
            @{Type=43; Left=813; Top=129; Width=112; Height=115; Text='Corner'}
        )
        foreach ($variant in $variants) {
            $shape = $page.Shapes.AddShape($variant.Type, $variant.Left, $variant.Top, $variant.Width, $variant.Height)
            $shape.Fill.ForeColor.RGB = 0xE1C999
            $shape.Line.Visible = 0
            $shape.Adjustments.Item(2) = 0.3
            $shape.Adjustments.Item(1) = 0.48
            $shape.Adjustments.Item(3) = 0.18
            $layout = $shape.TextFrame2
            $layout.AutoSize = 0
            $layout.WordWrap = -1
            $layout.MarginLeft = 8
            $layout.MarginRight = 13
            $layout.MarginTop = 5
            $layout.MarginBottom = 9
            $layout.VerticalAnchor = 3
            $layout.TextRange.Text = $variant.Text
            $layout.TextRange.Font.Name = 'Arial'
            $layout.TextRange.Font.Size = 11
            $layout.TextRange.Font.Fill.ForeColor.RGB = 0x161616
            $layout.TextRange.ParagraphFormat.Alignment = 2
            if (($pageNumber - 1) -band 1) { $shape.Flip(0) }
            if (($pageNumber - 1) -band 2) { $shape.Flip(1) }
        }
        $page.Export((Join-Path $dir "reference-$pageNumber.png"), 'PNG', 1440, 810)
    }
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }

$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge block-arrow-text
if ($LASTEXITCODE) { throw '箭头文字的画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被改写' }
$result = $result | ConvertFrom-Json
$edited = Join-Path $result.work (Split-Path -Leaf $sample)
$deck = $app.Presentations.Open($edited, -1, 0, 0)
try {
    $original = $deck.Slides.Item(1).Shapes.Item(1)
    $first = $original.TextFrame2
    $added = $deck.Slides.Item(1).Shapes.Item(13)
    if ([Math]::Abs($original.Height - $result.savedHeight * 0.75) -gt 0.05) {
        throw '保存后箭头高度不同于画布拖动值'
    }
    if ($first.TextRange.Text -ne 'Review' -or $first.VerticalAnchor -ne 1 -or
        $first.MarginLeft -ne 8 -or $first.MarginRight -ne 13 -or
        $first.MarginTop -ne 5 -or $first.MarginBottom -ne 9 -or $first.WordWrap -ne -1) {
        throw '保存后原箭头的文字、边距或对齐不一致'
    }
    if ($added.AutoShapeType -ne 37 -or $added.TextFrame2.TextRange.Text -ne 'Added arrow' -or
        $added.TextFrame2.VerticalAnchor -ne 3 -or $added.TextFrame2.TextRange.ParagraphFormat.Alignment -ne 2) {
        throw '保存后新增箭头的原生文字或居中属性不一致'
    }
    Get-Item -LiteralPath $edited
    "四页共 $($result.records.Count) 处文字，轮廓边缘最大误差 $([Math]::Round(($result.records.max | Measure-Object -Maximum).Maximum, 2)) 个幻灯片像素"
} finally { $deck.Close() }
