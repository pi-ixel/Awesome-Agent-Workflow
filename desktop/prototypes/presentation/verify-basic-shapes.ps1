param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '基础预设.pptx'
$types = 5,8,2,3
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    for ($n = 1; $n -le 2; $n++) {
        $page = $deck.Slides.Add($n, 12)
        $page.FollowMasterBackground = 0
        $page.Background.Fill.ForeColor.RGB = 0xFFFFFF
        for ($i = 0; $i -lt $types.Count; $i++) {
            $width = @(242,235,257,267)[$i]
            $height = @(122,145,123,130)[$i]
            $shape = $page.Shapes.AddShape($types[$i], 92 + ($i % 2) * 447, 70 + [Math]::Floor($i/2) * 239, $width, $height)
            $shape.Fill.ForeColor.RGB = 0xC17D32
            $shape.Line.Visible = 0
            if ($n -eq 1 -and $shape.Adjustments.Count -gt 0) {
                $shape.Adjustments.Item(1) = @(0.28,0,0.41,0.36)[$i]
            }
            $frame = $shape.TextFrame2
            $frame.AutoSize = 0
            $frame.VerticalAnchor = @(1,3,4,1)[$i]
            $frame.MarginLeft = 8
            $frame.MarginTop = 6
            $frame.MarginRight = 11
            $frame.MarginBottom = 8
            $frame.TextRange.Text = @('Rounded','Triangle','Parallel','Trapezoid')[$i]
            $frame.TextRange.Font.Name = 'Arial'
            $frame.TextRange.Font.Size = 15
            $frame.TextRange.Font.Fill.ForeColor.RGB = 0x151515
            $frame.TextRange.ParagraphFormat.Alignment = @(1,2,3,1)[$i]
            if ($n -eq 2) {
                $shape.Flip(0)
                if ($i % 2) { $shape.Flip(1) }
            }
        }
        $page.Export((Join-Path $dir "reference-$n.png"), 'PNG', 1440, 810)
    }
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }

$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge basic-shapes
if ($LASTEXITCODE) { throw '基础预设画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被改写' }
$result = $result | ConvertFrom-Json
$edited = Join-Path $result.work (Split-Path -Leaf $sample)
$deck = $app.Presentations.Open($edited, -1, 0, 0)
try {
    $items = $deck.Slides.Item(1).Shapes
    if ($items.Count -ne 7) { throw '保存后的图形和连线数量异常' }
    for ($i = 1; $i -le $types.Count; $i++) {
        if ($items.Item($i).AutoShapeType -ne $types[$i-1]) { throw "预设形状 $i 发生变化" }
    }
    if ([Math]::Abs($items.Item(1).Adjustments.Item(1) - 0.36) -gt 0.0001 -or
        [Math]::Abs($items.Item(3).Adjustments.Item(1) - 0.50) -gt 0.0001 -or
        [Math]::Abs($items.Item(1).Height - $result.roundedHeight * 0.75) -gt 0.001) {
        throw '保存后的半径或斜边偏移不同于草稿'
    }
    $link = $items.Item(5).ConnectorFormat
    if ($link.BeginConnectionSite -ne 6 -or $link.EndConnectionSite -ne 6 -or
        $link.BeginConnectedShape.Id -ne $items.Item(3).Id -or $link.EndConnectedShape.Id -ne $items.Item(2).Id) {
        throw '保存后的原生连接点异常'
    }
    if ($items.Item(6).AutoShapeType -ne 5 -or $items.Item(6).TextFrame2.TextRange.Text -ne 'Added rectangle' -or
        $items.Item(7).AutoShapeType -ne 8) { throw '新增图形或文字未写回原格式' }
    "$edited 已通过 PowerPoint 重开，八处轮廓重合度 $($result.outlineScores.overlap -join ', ')。最大文字边界误差 $([Math]::Round(($result.textErrors | Measure-Object -Maximum).Maximum, 2))。"
} finally { $deck.Close() }
