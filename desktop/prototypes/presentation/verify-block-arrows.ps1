param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '方向箭头.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $page = $deck.Slides.Add(1, 12)
    $page.FollowMasterBackground = 0
    $page.Background.Fill.ForeColor.RGB = 0xFFFFFF
    $types = 33,34,35,36,37,38,52,51,50
    $first = 0.3,0.6,0.42,0.7,0.55,0.4,0.66,0.52,0.61
    $second = 0.75,0.43,0.61,0.35,0.63,0.51,0,0,0.58
    for ($i = 0; $i -lt $types.Count; $i++) {
        $width = @(150,115,70,76,150,84,162,143,155)[$i]
        $height = @(72,85,125,132,84,116,92,109,107)[$i]
        $shape = $page.Shapes.AddShape($types[$i], 80 + ($i % 3) * 280, 36 + [Math]::Floor($i / 3) * 161, $width, $height)
        $shape.Fill.ForeColor.RGB = 0xC17D32
        $shape.Line.Visible = 0
        $shape.Adjustments.Item(1) = $first[$i]
        if ($shape.Adjustments.Count -eq 2) { $shape.Adjustments.Item(2) = $second[$i] }
    }
    $quad = $page.Shapes.AddShape(39, 813, 163, 119, 145)
    $quad.Fill.ForeColor.RGB = 0xC17D32
    $quad.Line.Visible = 0
    $quad.Adjustments.Item(1) = 0.34
    $quad.Adjustments.Item(2) = 0.27
    $quad.Adjustments.Item(3) = 0.17
    $variants = @(
        @{Type=40; Left=826; Top=25; Width=105; Height=119},
        @{Type=43; Left=811; Top=334; Width=125; Height=112}
    )
    foreach ($variant in $variants) {
        $shape = $page.Shapes.AddShape($variant.Type, $variant.Left, $variant.Top, $variant.Width, $variant.Height)
        $shape.Fill.ForeColor.RGB = 0xC17D32
        $shape.Line.Visible = 0
        $shape.Adjustments.Item(1) = 0.31
        $shape.Adjustments.Item(2) = 0.29
        $shape.Adjustments.Item(3) = 0.16
    }
    $deck.SaveAs($sample, 24)
    $height = [int][Math]::Round(1440 * $deck.PageSetup.SlideHeight / $deck.PageSetup.SlideWidth)
    $page.Export((Join-Path $dir 'reference-1.png'), 'PNG', 1440, $height)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge block-arrows
if ($LASTEXITCODE) { throw '方向箭头的画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被改写' }
$result = $result | ConvertFrom-Json
$edited = Join-Path $result.work (Split-Path -Leaf $sample)
$deck = $app.Presentations.Open($edited, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    if ($shapes.Count -ne 20) { throw '独立读取时对象数量不一致' }
    $kinds = 33,34,35,36,37,38,52,51,50,39,40,43,51,33,39
    for ($i = 1; $i -le $kinds.Count; $i++) {
        if ($shapes.Item($i).AutoShapeType -ne $kinds[$i-1]) { throw "图形 $i 类型不一致" }
    }
    $arrow = $shapes.Item(1)
    if ([Math]::Abs($arrow.Adjustments.Item(1) - 0.64) -gt 0.0001 -or
        [Math]::Abs($arrow.Adjustments.Item(2) - 0.31) -gt 0.0001) {
        throw 'PowerPoint 读回的箭杆粗细或长度不一致'
    }
    foreach ($i in 7,8,9) {
        $adjustments = $shapes.Item($i).Adjustments
        $value = @{7=0.32;8=0.43;9=0.42}[$i]
        if ([Math]::Abs($adjustments.Item(1) - $value) -gt 0.0001) {
            throw "PowerPoint 读回的第 $i 个对象调整点不一致"
        }
    }
    if ([Math]::Abs($shapes.Item(9).Adjustments.Item(2) - 0.49) -gt 0.0001) { throw '缺口箭头长度不一致' }
    $quad = $shapes.Item(10)
    $expectedQuad = 0.31,0.24,0.19
    for ($i = 1; $i -le 3; $i++) {
        if ([Math]::Abs($quad.Adjustments.Item($i) - $expectedQuad[$i-1]) -gt 0.0001) {
            throw "PowerPoint 读回的四向箭头调整点 $i 不一致"
        }
    }
    if ([Math]::Abs($shapes.Item(11).Adjustments.Item(1) - 0.42) -gt 0.0001 -or
        [Math]::Abs($shapes.Item(12).Adjustments.Item(3) - 0.53) -gt 0.0001) {
        throw 'PowerPoint 读回的三向或左上箭头调整值不一致'
    }
    $link = $shapes.Item(16).ConnectorFormat
    if ($link.BeginConnectedShape.Id -ne $shapes.Item(7).Id -or $link.BeginConnectionSite -ne 4 -or
        $link.EndConnectedShape.Id -ne $shapes.Item(9).Id -or $link.EndConnectionSite -ne 2) {
        throw 'PowerPoint 未保留流程箭头的原生连接点'
    }
    $quadLink = $shapes.Item(17).ConnectorFormat
    if ($quadLink.BeginConnectedShape.Id -ne $shapes.Item(10).Id -or $quadLink.BeginConnectionSite -ne 1 -or
        $quadLink.EndConnectedShape.Id -ne $shapes.Item(15).Id -or $quadLink.EndConnectionSite -ne 3) {
        throw 'PowerPoint 未保留四向箭头的原生连接点'
    }
    $variantLink = $shapes.Item(18).ConnectorFormat
    if ($variantLink.BeginConnectedShape.Id -ne $shapes.Item(11).Id -or $variantLink.BeginConnectionSite -ne 3 -or
        $variantLink.EndConnectedShape.Id -ne $shapes.Item(12).Id -or $variantLink.EndConnectionSite -ne 6) {
        throw 'PowerPoint 未保留三向或左上箭头的原生连接点'
    }
    if ($shapes.Item(19).AutoShapeType -ne 40 -or $shapes.Item(20).AutoShapeType -ne 43) {
        throw '新建的三向和左上箭头未保存为原生预设'
    }
    Get-Item -LiteralPath $edited
    "画布轮廓与 PowerPoint 的采样重合度：$($result.scores.overlap -join ', ')"
} finally { $deck.Close() }
