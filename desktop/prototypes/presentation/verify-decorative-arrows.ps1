param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '扫掠与带状箭头.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $slide.FollowMasterBackground = 0
    $slide.Background.Fill.ForeColor.RGB = 0xffffff
    $fixtures = @(
        @{Type=178; Name='扫掠'; X=45; Y=78; W=340; H=249; Guides=@(0.32,0.28)},
        @{Type=140; Name='带状'; X=510; Y=123; W=360; H=228; Guides=@(0.48,0.37,0.22)}
    )
    foreach ($fixture in $fixtures) {
        $shape = $slide.Shapes.AddShape($fixture.Type, $fixture.X, $fixture.Y, $fixture.W, $fixture.H)
        $shape.Name = "原有$($fixture.Name)箭头"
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
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'decorative-arrows'
if ($LASTEXITCODE) { throw '扫掠与带状箭头画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    $swoosh = $shapes.Item(1)
    $ribbon = $shapes.Item(2)
    $connection = $shapes.Item(3).ConnectorFormat
    if ($shapes.Count -ne 5 -or $swoosh.AutoShapeType -ne 178 -or $ribbon.AutoShapeType -ne 140 -or
        $shapes.Item(4).AutoShapeType -ne 140 -or $shapes.Item(5).AutoShapeType -ne 178 -or
        $swoosh.TextFrame.TextRange.Text -ne '扫掠说明' -or $ribbon.TextFrame.TextRange.Text -ne '带状说明' -or
        [Math]::Abs($swoosh.Adjustments.Item(1) - 0.42) -gt 0.0001 -or
        [Math]::Abs($ribbon.Adjustments.Item(3) - 0.28) -gt 0.0001 -or
        $connection.BeginConnectedShape.Id -ne $swoosh.Id -or $connection.BeginConnectionSite -ne 3 -or
        $connection.EndConnectedShape.Id -ne $ribbon.Id -or $connection.EndConnectionSite -ne 4) {
        throw 'PowerPoint 重开的箭头、文字、调整值或连接点不符'
    }
} finally { $deck.Close() }
$result | ConvertTo-Json -Depth 5 -Compress
