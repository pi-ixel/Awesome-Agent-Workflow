param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '弧形箭头.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
$fixtures = @(
    @{Type=45; Name='右'; X=54; Y=35; W=293; H=172; Guides=@(0.24,0.45,0.39)},
    @{Type=46; Name='左'; X=510; Y=45; W=289; H=165; Guides=@(0.22,0.41,0.36)},
    @{Type=47; Name='上'; X=100; Y=254; W=185; H=230; Guides=@(0.23,0.40,0.31)},
    @{Type=48; Name='下'; X=530; Y=265; W=214; H=216; Guides=@(0.28,0.43,0.35)}
)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $slide.FollowMasterBackground = 0
    $slide.Background.Fill.ForeColor.RGB = 0xffffff
    foreach ($fixture in $fixtures) {
        $shape = $slide.Shapes.AddShape($fixture.Type, $fixture.X, $fixture.Y, $fixture.W, $fixture.H)
        $shape.Name = "原有$($fixture.Name)弧形箭头"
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
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'curved-arrows'
if ($LASTEXITCODE) { throw '弧形箭头画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $slide = $deck.Slides.Item(1)
    $shapes = $slide.Shapes
    for ($i = 0; $i -lt $fixtures.Count; $i++) {
        $shape = $shapes.Item($i + 1)
        if ($shape.AutoShapeType -ne $fixtures[$i].Type -or
            $shape.TextFrame.TextRange.Text -ne "$($fixtures[$i].Name)弧形说明") {
            throw "PowerPoint 重开的第 $($i+1) 个弧形箭头不符"
        }
    }
    $connection = $shapes.Item(5).ConnectorFormat
    if ($shapes.Count -ne 7 -or $shapes.Item(6).AutoShapeType -ne 48 -or $shapes.Item(7).AutoShapeType -ne 46 -or
        [Math]::Abs($shapes.Item(1).Adjustments.Item(3) - 0.31) -gt 0.0001 -or
        [Math]::Abs($shapes.Item(3).Adjustments.Item(2) - 0.46) -gt 0.0001 -or
        $connection.BeginConnectedShape.Id -ne $shapes.Item(1).Id -or $connection.BeginConnectionSite -ne 4 -or
        $connection.EndConnectedShape.Id -ne $shapes.Item(3).Id -or $connection.EndConnectionSite -ne 1) {
        throw 'PowerPoint 重开的预设、调整值或连接点不符'
    }
    $slide.Export((Join-Path $dir 'PowerPoint 弧形箭头.png'), 'PNG', 1440, 810)
} finally { $deck.Close() }
$result | ConvertTo-Json -Depth 5 -Compress
