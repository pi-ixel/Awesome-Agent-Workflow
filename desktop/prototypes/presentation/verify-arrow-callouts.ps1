param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '标注箭头.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $slide.FollowMasterBackground = 0
    $slide.Background.Fill.ForeColor.RGB = 0xffffff
    $samples = @(
        @{Type=53; Name='向右'; X=35; Y=45; W=209; H=134; Box=0.55},
        @{Type=54; Name='向左'; X=265; Y=42; W=200; H=146; Box=0.51},
        @{Type=55; Name='向上'; X=521; Y=30; W=150; H=186; Box=0.47},
        @{Type=56; Name='向下'; X=735; Y=30; W=143; H=190; Box=0.61},
        @{Type=57; Name='左右'; X=40; Y=288; W=227; H=152; Box=0.46},
        @{Type=58; Name='上下'; X=341; Y=275; W=162; H=219; Box=0.43},
        @{Type=59; Name='四向'; X=608; Y=281; W=249; H=190; Box=0.41}
    )
    foreach ($fixture in $samples) {
        $shape = $slide.Shapes.AddShape($fixture.Type, $fixture.X, $fixture.Y, $fixture.W, $fixture.H)
        $shape.Name = "原有$($fixture.Name)标注"
        $shape.Fill.ForeColor.RGB = 0xC17D32
        $shape.Line.Visible = 0
        $adjustments = @(0.27, 0.29, 0.19, $fixture.Box)
        for ($i = 0; $i -lt $adjustments.Count; $i++) { $shape.Adjustments.Item($i + 1) = $adjustments[$i] }
    }
    $deck.SaveAs($sample, 24)
    $slide.Export((Join-Path $dir 'reference-1.png'), 'PNG', 1440, 810)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'arrow-callouts'
if ($LASTEXITCODE) { throw '标注箭头画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被改动' }
$result = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $slide = $deck.Slides.Item(1)
    $shapes = $slide.Shapes
    $types = 53,54,55,56,57,58,59
    $labels = '向右','向左','向上','向下','左右','上下','四向'
    $boxes = 0.42,0.51,0.39,0.61,0.46,0.43,0.47
    foreach ($i in 0..6) {
        $shape = $shapes.Item($i+1)
        if ($shape.AutoShapeType -ne $types[$i] -or
            $shape.TextFrame.TextRange.Text -ne "$($labels[$i])说明" -or
            [Math]::Abs($shape.Adjustments.Item(4) - $boxes[$i]) -gt 0.0001) {
            throw "PowerPoint 重开的第 $($i+1) 个标注箭头不符"
        }
    }
    $connection = $shapes.Item(8).ConnectorFormat
    if ($shapes.Count -ne 10 -or $shapes.Item(9).AutoShapeType -ne 56 -or $shapes.Item(10).AutoShapeType -ne 59 -or
        $connection.BeginConnectedShape.Id -ne $shapes.Item(1).Id -or $connection.BeginConnectionSite -ne 1 -or
        $connection.EndConnectedShape.Id -ne $shapes.Item(3).Id -or $connection.EndConnectionSite -ne 2) {
        throw '原生箭头预设或连接点未保留'
    }
    $slide.Export((Join-Path $dir 'PowerPoint 标注箭头.png'), 'PNG', 1440, 810)
} finally { $deck.Close() }
$result | ConvertTo-Json -Depth 5 -Compress
