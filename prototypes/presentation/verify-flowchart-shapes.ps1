param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '流程图预设.pptx'
$types = 61,63,64,71,72,70,81,82,74,75,79,80,66,65,73,69,62,84,88,67,68,86,87,85,139,83,78,76,77
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 810
    $slide = $deck.Slides.Add(1, 12)
    $slide.FollowMasterBackground = 0
    $slide.Background.Fill.ForeColor.RGB = 0xffffff
    for ($i = 0; $i -lt $types.Count; $i++) {
        $x = 18 + ($i % 6) * 155
        $y = 23 + [Math]::Floor($i / 6) * 167
        $shape = $slide.Shapes.AddShape($types[$i], $x, $y, 125, 102)
        $shape.Name = "原有流程图$($i+1)"
        $shape.Fill.ForeColor.RGB = 0xC17D32
        $shape.Line.Visible = 0
    }
    $detail = $deck.Slides.Add(2, 12)
    $detail.FollowMasterBackground = 0
    $detail.Background.Fill.ForeColor.RGB = 0xffffff
    $seamTypes = 80,66,65,86,87,68,139,78,77
    for ($i = 0; $i -lt $seamTypes.Count; $i++) {
        $shape = $detail.Shapes.AddShape($seamTypes[$i], 49 + ($i % 3) * 310, 30 + [Math]::Floor($i / 3) * 250, 240, 190)
        $shape.Fill.ForeColor.RGB = 0xC17D32
        $shape.Line.ForeColor.RGB = 0x3020E1
        $shape.Line.Weight = 3
    }
    $labels = $deck.Slides.Add(3, 12)
    $labels.FollowMasterBackground = 0
    $labels.Background.Fill.ForeColor.RGB = 0xffffff
    $labelTypes = 67,68,86,87,88,139
    for ($i = 0; $i -lt $labelTypes.Count; $i++) {
        $shape = $labels.Shapes.AddShape($labelTypes[$i], 49 + ($i % 3) * 310, 150 + [Math]::Floor($i / 3) * 250, 240, 190)
        $shape.Fill.ForeColor.RGB = 0xC17D32
        $shape.Line.Visible = 0
        $frame = $shape.TextFrame2
        $frame.AutoSize = 0
        $frame.VerticalAnchor = 1
        $frame.MarginLeft = 8
        $frame.MarginTop = 6
        $frame.TextRange.Text = 'CHECK'
        $frame.TextRange.Font.Name = 'Arial'
        $frame.TextRange.Font.Size = 15
        $frame.TextRange.Font.Fill.ForeColor.RGB = 0x151515
        $frame.TextRange.ParagraphFormat.Alignment = 1
    }
    $deck.SaveAs($sample, 24)
    $slide.Export((Join-Path $dir 'reference-1.png'), 'PNG', 1440, 1215)
    $detail.Export((Join-Path $dir 'reference-2.png'), 'PNG', 1440, 1215)
    $labels.Export((Join-Path $dir 'reference-3.png'), 'PNG', 1440, 1215)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'flowchart-shapes'
if ($LASTEXITCODE) { throw '流程图预设画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    $maxPortError = 0.0
    for ($i = 0; $i -lt $types.Count; $i++) {
        $shape = $shapes.Item($i + 1)
        if ($shape.AutoShapeType -ne $types[$i]) { throw "第 $($i+1) 个流程图预设不符" }
        $ports = $result.ports[$i]
        if ($shape.ConnectionSiteCount -ne $ports.Count) { throw "第 $($i+1) 个流程图连接点数量不符" }
        for ($site = 0; $site -lt $ports.Count; $site++) {
            $probe = $shapes.AddConnector(1, 0, 0, 960, 810)
            try {
                $probe.ConnectorFormat.BeginConnect($shape, $site + 1)
                $x = if ($probe.HorizontalFlip) { $probe.Left + $probe.Width } else { $probe.Left }
                $y = if ($probe.VerticalFlip) { $probe.Top + $probe.Height } else { $probe.Top }
                $deviation = [Math]::Max([Math]::Abs($x - $ports[$site][0]), [Math]::Abs($y - $ports[$site][1]))
                if ($deviation -gt 0.01) {
                    throw "流程图 $($i+1) 连接点 $($site+1) 偏差 $deviation pt，PowerPoint ($x, $y)，原型 ($($ports[$site] -join ', '))"
                }
                $maxPortError = [Math]::Max($maxPortError, $deviation)
            } finally { $probe.Delete() }
        }
    }
    $link = $shapes.Item($types.Count + 1).ConnectorFormat
    $multidocumentIndex = [Array]::IndexOf($types, 68) + 1
    if ($shapes.Count -ne ($types.Count + 3) -or $shapes.Item($types.Count + 2).AutoShapeType -ne 63 -or $shapes.Item($types.Count + 3).AutoShapeType -ne 68 -or
        $shapes.Item(2).TextFrame.TextRange.Text -ne '已核对？' -or $shapes.Item(3).TextFrame.TextRange.Text -ne '读取数据' -or
        $shapes.Item($multidocumentIndex).TextFrame.TextRange.Text -ne '多文档说明' -or
        $link.BeginConnectedShape.Id -ne $shapes.Item(3).Id -or $link.BeginConnectionSite -ne 6 -or
        $link.EndConnectedShape.Id -ne $shapes.Item(15).Id -or $link.EndConnectionSite -ne 2) {
        throw 'PowerPoint 重开的流程图、文字或连接点不符'
    }
    $result | Add-Member -NotePropertyName maxPortError -NotePropertyValue $maxPortError
} finally { $deck.Close() }
$result | Select-Object saved, work, scores, strokeSamples, maxTextError, maxPortError | ConvertTo-Json -Depth 5 -Compress
