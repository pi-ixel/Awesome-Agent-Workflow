param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$Edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
)

$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory -ErrorAction Stop).FullName
$sample = Join-Path $dir '效果体验.pptx'
$picture = Join-Path $dir '图片.png'
$app = New-Object -ComObject PowerPoint.Application
$doc = $app.Presentations.Add(0)
try {
    $slide = $doc.Slides.Add(1,12)
    $primary = $slide.Shapes.AddShape(5,80,110,225,110)
    $primary.TextFrame.TextRange.Text = '效果预览'
    $primary.Export($picture, 2)
    $slide.Shapes.AddShape(9,390,110,170,110).TextFrame.TextRange.Text = '圆形'
    $rect = $slide.Shapes.AddShape(1,100,320,90,60)
    $round = $slide.Shapes.AddShape(5,235,320,90,60)
    $null = $slide.Shapes.Range(@($rect.Name,$round.Name)).Group()
    $null = $slide.Shapes.AddPicture($picture,0,-1,440,320,205,90)
    $doc.SaveAs($sample,24)
} finally { $doc.Close() }

$run = node (Join-Path $PSScriptRoot 'verify-desktop-editor.cjs') $sample $Edge --object-effects
if ($LASTEXITCODE) { throw '效果面板回归失败' }
$result = $run | ConvertFrom-Json
$doc = $app.Presentations.Open($result.sample,-1,0,0)
try {
    $shape = $doc.Slides.Item(1).Shapes.Item(1)
    if ($shape.Shadow.Blur -lt 50 -or $shape.Shadow.Blur -gt 70 -or
        $shape.Glow.Radius -ne 8 -or $shape.Reflection.Size -ne 30 -or
        $shape.SoftEdge.Radius -ne 2.5 -or $shape.ThreeD.Depth -ne 6 -or
        $shape.ThreeD.RotationX -ne 25 -or $shape.ThreeD.RotationY -ne 35 -or
        $shape.TextFrame.TextRange.Font.Color.RGB -ne 0xC47244 -or
        $doc.Slides.Item(1).Shapes.Item(2).Glow.Radius -ne 6) {
        throw 'PowerPoint 回读的效果或颜色与编辑器输入不符'
    }
    $result | ConvertTo-Json
} finally { $doc.Close() }
