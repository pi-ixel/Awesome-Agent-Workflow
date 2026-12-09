param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '上弯与条纹箭头.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $slide.FollowMasterBackground = 0
    $slide.Background.Fill.ForeColor.RGB = 0xffffff
    $bent = $slide.Shapes.AddShape(44, 75, 104, 301, 178)
    $striped = $slide.Shapes.AddShape(49, 515, 101, 177, 255)
    $bent.Name = '原有上弯箭头'
    $striped.Name = '原有条纹右箭头'
    $guides = @((0.27,0.32,0.23), (0.63,0.57))
    $shapes = @($bent, $striped)
    for ($i = 0; $i -lt $shapes.Count; $i++) {
        $shape = $shapes[$i]
        $shape.Fill.ForeColor.RGB = 0xC17D32
        $shape.Line.Visible = 0
        for ($j = 0; $j -lt $guides[$i].Count; $j++) {
            $shape.Adjustments.Item($j + 1) = $guides[$i][$j]
        }
    }
    $deck.SaveAs($sample, 24)
    $slide.Export((Join-Path $dir 'reference-1.png'), 'PNG', 1440, 810)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'bent-striped-arrows'
if ($LASTEXITCODE) { throw '上弯与条纹箭头画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    if ($shapes.Count -ne 5 -or $shapes.Item(1).AutoShapeType -ne 44 -or $shapes.Item(2).AutoShapeType -ne 49 -or
        $shapes.Item(4).AutoShapeType -ne 44 -or $shapes.Item(5).AutoShapeType -ne 49) {
        throw 'PowerPoint 重开的箭头类型或数量不符'
    }
    $bent = $shapes.Item(1)
    $striped = $shapes.Item(2)
    $connection = $shapes.Item(3).ConnectorFormat
    if ($bent.TextFrame.TextRange.Text -ne '上弯说明' -or $striped.TextFrame.TextRange.Text -ne '条纹说明' -or
        [Math]::Abs($bent.Adjustments.Item(1) - 0.36) -gt 0.0001 -or
        [Math]::Abs($striped.Adjustments.Item(2) - 0.35) -gt 0.0001 -or
        $connection.BeginConnectedShape.Id -ne $bent.Id -or $connection.BeginConnectionSite -ne 5 -or
        $connection.EndConnectedShape.Id -ne $striped.Id -or $connection.EndConnectionSite -ne 1) {
        throw 'PowerPoint 重开的箭头文字、调整值或原生连接点不符'
    }
    $deck.Slides.Item(1).Export((Join-Path $result.work 'PowerPoint 上弯与条纹箭头.png'), 'PNG', 1440, 810)
} finally { $deck.Close() }
$result | ConvertTo-Json -Depth 5 -Compress
