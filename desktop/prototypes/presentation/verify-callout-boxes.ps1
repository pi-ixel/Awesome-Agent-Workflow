param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '标注框预设.pptx'
$types = 105,106,107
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
            $shape = $slide.Shapes.AddShape($types[$i], @(120,540,384)[$i], @(98,125,310)[$i], @(212,205,200)[$i], @(115,113,135)[$i])
            $shape.Name = "原有标注框$($i+1)"
            $shape.Fill.ForeColor.RGB = 0xC17D32
            $shape.Line.Visible = 0
            $first = @(-0.79,0.2,0.83)
            $second = @(0.18,-0.82,0.53)
            if ($n -eq 2) {
                $first = @(0.9,-0.28,-0.4)
                $second = @(0.38,0.83,-0.68)
                if ($i -eq 2) { $shape.Flip(0) }
            }
            $shape.Adjustments.Item(1) = $first[$i]
            $shape.Adjustments.Item(2) = $second[$i]
            if ($i -eq 1 -and $shape.Adjustments.Count -ge 3) { $shape.Adjustments.Item(3) = 0.18 }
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
        $slide.Export((Join-Path $dir "reference-$n.png"), 'PNG', 1440, 810)
    }
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'callout-boxes'
if ($LASTEXITCODE) { throw '标注框预设验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    $maxPortError = 0.0
    for ($i = 0; $i -lt $types.Count; $i++) {
        $shape = $shapes.Item($i + 1)
        if ($shape.AutoShapeType -ne $types[$i] -or
            $shape.TextFrame.TextRange.Text -ne 'CHECK') {
            throw "第 $($i+1) 个标注框类型或文字不符"
        }
        $ports = $result.ports[$i]
        if ($shape.ConnectionSiteCount -ne $ports.Count) { throw "第 $($i+1) 个标注框连接点数量不符" }
        for ($site = 0; $site -lt $ports.Count; $site++) {
            $probe = $shapes.AddConnector(1, 0, 0, 960, 540)
            try {
                $probe.ConnectorFormat.BeginConnect($shape, $site + 1)
                $x = if ($probe.HorizontalFlip) { $probe.Left + $probe.Width } else { $probe.Left }
                $y = if ($probe.VerticalFlip) { $probe.Top + $probe.Height } else { $probe.Top }
                $deviation = [Math]::Max([Math]::Abs($x - $ports[$site][0]), [Math]::Abs($y - $ports[$site][1]))
                if ($deviation -gt 0.015) { throw "标注框 $($i+1) 的连接点 $($site+1) 偏差 $deviation pt" }
                $maxPortError = [Math]::Max($maxPortError, $deviation)
            } finally { $probe.Delete() }
        }
    }
    $link = $shapes.Item(4).ConnectorFormat
    if ($shapes.Count -ne 6 -or $shapes.Item(5).AutoShapeType -ne 106 -or $shapes.Item(6).AutoShapeType -ne 107 -or
        [Math]::Abs($shapes.Item(1).Adjustments.Item(1) - (-0.66)) -gt 0.0001 -or
        [Math]::Abs($shapes.Item(3).Adjustments.Item(2) - (-0.63)) -gt 0.0001 -or
        $link.BeginConnectedShape.Id -ne $shapes.Item(1).Id -or $link.BeginConnectionSite -ne 5 -or
        $link.EndConnectedShape.Id -ne $shapes.Item(3).Id -or $link.EndConnectionSite -ne 9) {
        throw 'PowerPoint 重开的标注框、指向点调整值或连线不符'
    }
    $result | Add-Member -NotePropertyName maxPortError -NotePropertyValue $maxPortError
} finally { $deck.Close() }
$result | Select-Object saved, work, scores, maxTextError, maxPortError | ConvertTo-Json -Depth 5 -Compress
