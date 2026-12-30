param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '多边形预设.pptx'
$types = 12,10,145,6,144,146,143
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $slide.FollowMasterBackground = 0
    $slide.Background.Fill.ForeColor.RGB = 0xffffff
    for ($i = 0; $i -lt $types.Count; $i++) {
        $shape = $slide.Shapes.AddShape($types[$i], 19 + ($i % 4) * 232, 130 + [Math]::Floor($i / 4) * 204, 181 + $i * 4, 125 + ($i % 3) * 5)
        $shape.Name = "原有多边形$($i+1)"
        $shape.Fill.ForeColor.RGB = 0xC17D32
        $shape.Line.Visible = 0
        if ($types[$i] -eq 10) { $shape.Adjustments.Item(1) = 0.43 }
        if ($types[$i] -eq 6) { $shape.Adjustments.Item(1) = 0.29 }
        if ($types[$i] -eq 143) {
            $shape.Adjustments.Item(1) = 0.34
            $shape.Adjustments.Item(2) = 0.52
            $shape.Flip(0)
        }
        $frame = $shape.TextFrame2
        $frame.AutoSize = 0
        $frame.VerticalAnchor = 1
        $frame.MarginLeft = 6
        $frame.MarginTop = 5
        $frame.TextRange.Text = 'CHECK'
        $frame.TextRange.Font.Name = 'Arial'
        $frame.TextRange.Font.Size = 14
        $frame.TextRange.Font.Fill.ForeColor.RGB = 0x151515
        $frame.TextRange.ParagraphFormat.Alignment = 1
    }
    $deck.SaveAs($sample, 24)
    $slide.Export((Join-Path $dir 'reference-1.png'), 'PNG', 1440, 810)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'polygon-shapes'
if ($LASTEXITCODE) { throw '多边形预设验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    $maxPortError = 0.0
    for ($i = 0; $i -lt $types.Count; $i++) {
        $shape = $shapes.Item($i + 1)
        if ($shape.AutoShapeType -ne $types[$i] -or $shape.TextFrame.TextRange.Text -ne 'CHECK') {
            throw "第 $($i+1) 个多边形预设内容不符"
        }
        $ports = $result.ports[$i]
        if ($shape.ConnectionSiteCount -ne $ports.Count) { throw "第 $($i+1) 个多边形连接点数量不符" }
        for ($site = 0; $site -lt $ports.Count; $site++) {
            $probe = $shapes.AddConnector(1, 0, 0, 960, 540)
            try {
                $probe.ConnectorFormat.BeginConnect($shape, $site + 1)
                $x = if ($probe.HorizontalFlip) { $probe.Left + $probe.Width } else { $probe.Left }
                $y = if ($probe.VerticalFlip) { $probe.Top + $probe.Height } else { $probe.Top }
                $deviation = [Math]::Max([Math]::Abs($x - $ports[$site][0]), [Math]::Abs($y - $ports[$site][1]))
                if ($deviation -gt 0.015) { throw "多边形 $($i+1) 连接点 $($site+1) 偏差 $deviation pt，参考 ($x, $y)，原型 ($($ports[$site] -join ', '))" }
                $maxPortError = [Math]::Max($maxPortError, $deviation)
            } finally { $probe.Delete() }
        }
    }
    $link = $shapes.Item(8).ConnectorFormat
    if ($shapes.Count -ne 10 -or $shapes.Item(9).AutoShapeType -ne 10 -or $shapes.Item(10).AutoShapeType -ne 143 -or
        [Math]::Abs($shapes.Item(2).Adjustments.Item(1) - 0.36) -gt 0.0001 -or
        [Math]::Abs($shapes.Item(7).Adjustments.Item(1) - 0.25) -gt 0.0001 -or
        [Math]::Abs($shapes.Item(7).Adjustments.Item(2) - 0.44) -gt 0.0001 -or
        $link.BeginConnectedShape.Id -ne $shapes.Item(2).Id -or $link.BeginConnectionSite -ne 2 -or
        $link.EndConnectedShape.Id -ne $shapes.Item(7).Id -or $link.EndConnectionSite -ne 1) {
        throw 'PowerPoint 重开的多边形、调整值或连线不符'
    }
    $result | Add-Member -NotePropertyName maxPortError -NotePropertyValue $maxPortError
} finally { $deck.Close() }
$result | Select-Object saved, work, scores, maxTextError, maxPortError | ConvertTo-Json -Depth 5 -Compress
