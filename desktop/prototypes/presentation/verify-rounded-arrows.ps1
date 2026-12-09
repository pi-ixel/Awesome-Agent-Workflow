param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '弯曲与掉头箭头.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $slide.FollowMasterBackground = 0
    $slide.Background.Fill.ForeColor.RGB = 0xffffff
    $samples = @(
        @{Type=41; Name='弯曲右箭头'; X=80; Y=104; W=325; H=246; Guides=@(0.27,0.32,0.23,0.49)},
        @{Type=42; Name='掉头箭头'; X=540; Y=117; W=226; H=303; Guides=@(0.24,0.22,0.23,0.38,0.78)}
    )
    foreach ($fixture in $samples) {
        $shape = $slide.Shapes.AddShape($fixture.Type, $fixture.X, $fixture.Y, $fixture.W, $fixture.H)
        $shape.Name = "原有$($fixture.Name)"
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
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'rounded-arrows'
if ($LASTEXITCODE) { throw '弯曲与掉头箭头画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $slide = $deck.Slides.Item(1)
    $shapes = $slide.Shapes
    $bend = $shapes.Item(1)
    $uturn = $shapes.Item(2)
    $connection = $shapes.Item(3).ConnectorFormat
    if ($shapes.Count -ne 5 -or $bend.AutoShapeType -ne 41 -or $uturn.AutoShapeType -ne 42 -or
        $shapes.Item(4).AutoShapeType -ne 41 -or $shapes.Item(5).AutoShapeType -ne 42 -or
        $bend.TextFrame.TextRange.Text -ne '弯曲说明' -or $uturn.TextFrame.TextRange.Text -ne '掉头说明' -or
        [Math]::Abs($bend.Adjustments.Item(4) - 0.39) -gt 0.0001 -or
        [Math]::Abs($uturn.Adjustments.Item(5) - 0.83) -gt 0.0001 -or
        $connection.BeginConnectedShape.Id -ne $bend.Id -or $connection.BeginConnectionSite -ne 4 -or
        $connection.EndConnectedShape.Id -ne $uturn.Id -or $connection.EndConnectionSite -ne 2) {
        throw 'PowerPoint 重开的箭头预设、文字、调整值或连接点不符'
    }
    $slide.Export((Join-Path $dir 'PowerPoint 弯曲与掉头箭头.png'), 'PNG', 1440, 810)
} finally { $deck.Close() }
$result | ConvertTo-Json -Depth 5 -Compress
