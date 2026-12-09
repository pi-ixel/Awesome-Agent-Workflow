param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '圆角与切角矩形.pptx'
$types = 151,153,152,155,157,156,154
$guides = @(@(0.36), @(0.39,0.18), @(0.28,0.41), @(0.35), @(0.38,0.19), @(0.22,0.43), @(0.31,0.39))
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    for ($n = 1; $n -le 2; $n++) {
        $slide = $deck.Slides.Add($n, 12)
        $slide.FollowMasterBackground = 0
        $slide.Background.Fill.ForeColor.RGB = 0xffffff
        for ($i = 0; $i -lt $types.Count; $i++) {
            $shape = $slide.Shapes.AddShape($types[$i], 20 + ($i % 4) * 230, 112 + [Math]::Floor($i / 4) * 195, 180 + $i * 4, 132)
            $shape.Name = "原有矩形$($i+1)"
            $shape.Fill.ForeColor.RGB = 0xC17D32
            $shape.Line.Visible = 0
            if ($n -eq 1) {
                for ($j = 0; $j -lt $guides[$i].Count; $j++) { $shape.Adjustments.Item($j+1) = $guides[$i][$j] }
            } else {
                $shape.Flip(0)
                if ($i % 2) { $shape.Flip(1) }
            }
            $frame = $shape.TextFrame2
            $frame.AutoSize = 0
            $frame.VerticalAnchor = @(1,1,4,1,1,3,1)[$i]
            $frame.MarginLeft = 8
            $frame.MarginTop = 6
            $frame.MarginRight = 9
            $frame.MarginBottom = 7
            $frame.TextRange.Text = 'CORNER'
            $frame.TextRange.Font.Name = 'Arial'
            $frame.TextRange.Font.Size = 15
            $frame.TextRange.Font.Fill.ForeColor.RGB = 0x151515
            $frame.TextRange.ParagraphFormat.Alignment = @(3,1,3,3,1,1,3)[$i]
        }
        $slide.Export((Join-Path $dir "reference-$n.png"), 'PNG', 1440, 810)
    }
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'corner-rectangles'
if ($LASTEXITCODE) { throw '圆角与切角矩形画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    for ($i = 0; $i -lt $types.Count; $i++) {
        if ($shapes.Item($i + 1).AutoShapeType -ne $types[$i] -or
            $shapes.Item($i + 1).TextFrame.TextRange.Text -ne 'CORNER') {
            throw "PowerPoint 重开的第 $($i+1) 个预设或文字不符"
        }
    }
    $link = $shapes.Item(8).ConnectorFormat
    if ($shapes.Count -ne 10 -or $shapes.Item(9).AutoShapeType -ne 154 -or $shapes.Item(10).AutoShapeType -ne 157 -or
        [Math]::Abs($shapes.Item(1).Adjustments.Item(1) - 0.42) -gt 0.0001 -or
        [Math]::Abs($shapes.Item(7).Adjustments.Item(1) - 0.21) -gt 0.0001 -or
        [Math]::Abs($shapes.Item(7).Adjustments.Item(2) - 0.33) -gt 0.0001 -or
        [Math]::Abs($shapes.Item(7).Width - 235) -gt 0.0001 -or
        $link.BeginConnectedShape.Id -ne $shapes.Item(1).Id -or $link.BeginConnectionSite -ne 4 -or
        $link.EndConnectedShape.Id -ne $shapes.Item(7).Id -or $link.EndConnectionSite -ne 1) {
        throw 'PowerPoint 重开的预设、调整值或连线不符'
    }
} finally { $deck.Close() }
$result | ConvertTo-Json -Depth 5 -Compress
