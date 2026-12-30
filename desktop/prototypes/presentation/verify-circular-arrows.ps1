param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '环形箭头.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
$fixtures = @(
    @{Type=60; Name='顺时针'; X=31; Y=53; W=259; H=181; Guides=@(0.14,22,-35,150,0.15)},
    @{Type=176; Name='逆时针'; X=380; Y=203; W=185; H=241; Guides=@(0.13,-15,32,165,0.17)},
    @{Type=177; Name='双向'; X=640; Y=47; W=285; H=221; Guides=@(0.16,18,-30,-160,0.145)}
)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $slide.FollowMasterBackground = 0
    $slide.Background.Fill.ForeColor.RGB = 0xffffff
    foreach ($fixture in $fixtures) {
        $shape = $slide.Shapes.AddShape($fixture.Type, $fixture.X, $fixture.Y, $fixture.W, $fixture.H)
        $shape.Name = "原有$($fixture.Name)环形箭头"
        $shape.Fill.ForeColor.RGB = 0xC17D32
        $shape.Line.Visible = 0
        for ($i = 0; $i -lt $fixture.Guides.Count; $i++) {
            $shape.Adjustments.Item($i + 1) = $fixture.Guides[$i]
        }
    }
    $deck.SaveAs($sample, 24)
    $slide.Export((Join-Path $dir 'reference-1.png'), 'PNG', 1440, 810)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'circular-arrows'
if ($LASTEXITCODE) { throw '环形箭头画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $slide = $deck.Slides.Item(1)
    $shapes = $slide.Shapes
    for ($i = 0; $i -lt $fixtures.Count; $i++) {
        $shape = $shapes.Item($i + 1)
        if ($shape.AutoShapeType -ne $fixtures[$i].Type -or
            $shape.TextFrame.TextRange.Text -ne "$($fixtures[$i].Name)说明") {
            throw "PowerPoint 重开的第 $($i+1) 个环形箭头不符"
        }
    }
    $connection = $shapes.Item(4).ConnectorFormat
    if ($shapes.Count -ne 6 -or $shapes.Item(5).AutoShapeType -ne 176 -or $shapes.Item(6).AutoShapeType -ne 177 -or
        [Math]::Abs($shapes.Item(1).Adjustments.Item(4) - 160) -gt 0.0001 -or
        [Math]::Abs($shapes.Item(3).Adjustments.Item(4) - (-165)) -gt 0.0001 -or
        $connection.BeginConnectedShape.Id -ne $shapes.Item(1).Id -or $connection.BeginConnectionSite -ne 1 -or
        $connection.EndConnectedShape.Id -ne $shapes.Item(3).Id -or $connection.EndConnectionSite -ne 1) {
        throw 'PowerPoint 重开的预设、角度或连接点不符'
    }
    $maxPortError = 0.0
    for ($i = 0; $i -lt $fixtures.Count; $i++) {
        $shape = $shapes.Item($i + 1)
        $ports = $result.ports[$i]
        if ($shape.ConnectionSiteCount -ne $ports.Count) { throw '连接点数量不符' }
        for ($site = 0; $site -lt $ports.Count; $site++) {
            $probe = $shapes.AddConnector(1, 0, 0, 960, 540)
            try {
                $probe.ConnectorFormat.BeginConnect($shape, $site + 1)
                $x = if ($probe.HorizontalFlip) { $probe.Left + $probe.Width } else { $probe.Left }
                $y = if ($probe.VerticalFlip) { $probe.Top + $probe.Height } else { $probe.Top }
                $deviation = [Math]::Max([Math]::Abs($x - $ports[$site][0]), [Math]::Abs($y - $ports[$site][1]))
                if ($deviation -gt 0.01) {
                    throw "第 $($i+1) 个箭头的第 $($site+1) 个连接点偏差 $deviation pt，PowerPoint ($x, $y)，原型 ($($ports[$site] -join ', '))"
                }
                $maxPortError = [Math]::Max($maxPortError, $deviation)
            } finally { $probe.Delete() }
        }
    }
    $result | Add-Member -NotePropertyName maxPortError -NotePropertyValue $maxPortError
    $slide.Export((Join-Path $dir 'PowerPoint 环形箭头.png'), 'PNG', 1440, 810)
} finally { $deck.Close() }
$result | ConvertTo-Json -Depth 5 -Compress
