param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$NativeFixture,
    [string]$Cli = $env:AAW_SLIDES_EXE,
    [string]$Edge = (Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe')
)
$ErrorActionPreference = 'Stop'
$root = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $root '跨组连线与取消组合.pptx'
$app = New-Object -ComObject PowerPoint.Application
if ($NativeFixture) {
    Copy-Item -LiteralPath $NativeFixture -Destination $source
} else {
    $deck = $app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth = 720
        $deck.PageSetup.SlideHeight = 405
        foreach ($page in 1..2) {
            $slide = $deck.Slides.Add($page, 12)
            $inside = $slide.Shapes.AddShape(1, 135, 100, 106, 68)
            $inside.Name = 'Inside port'
            $inside.TextFrame.TextRange.Text = 'Internal shape'
            $outside = $slide.Shapes.AddShape(1, 535, 225, 92, 57)
            $outside.Name = 'Outside port'
            $outside.TextFrame.TextRange.Text = 'External target'
            $label = $slide.Shapes.AddTextbox(1, 160, 192, 170, 52)
            $label.Name = 'Rich label'
            $label.TextFrame.TextRange.Text = 'Keep these words'
            $label.TextFrame.TextRange.Font.Name = 'Arial'
            $label.TextFrame.TextRange.Font.Size = 15
            $label.TextFrame.TextRange.Characters(6, 5).Font.Bold = -1
            $label.TextFrame.TextRange.Characters(12, 5).Font.Color.RGB = 0x00109E
            if ($page -eq 1) {
                $elbow = $slide.Shapes.AddConnector(2, 250, 138, 520, 269)
                $elbow.Name = 'Grouped elbow'
                $elbow.ConnectorFormat.BeginConnect($inside, 4)
                $elbow.ConnectorFormat.EndConnect($outside, 2)
                $curve = $slide.Shapes.AddConnector(3, 70, 65, 140, 150)
                $curve.Name = 'External curved line'
                $curve.ConnectorFormat.EndConnect($inside, 1)
                $group = $slide.Shapes.Range(@($inside.Name, $label.Name, $elbow.Name)).Group()
            } else {
                $line = $slide.Shapes.AddLine(250, 107, 430, 160)
                $line.Name = 'Native intermediate line'
                $line.ConnectorFormat.BeginConnect($inside, 4)
                $curve = $slide.Shapes.AddConnector(3, 270, 60, 540, 250)
                $curve.Name = 'Dependent curved line'
                $curve.ConnectorFormat.BeginConnect($line, 1)
                $curve.ConnectorFormat.EndConnect($outside, 2)
                $group = $slide.Shapes.Range(@($inside.Name, $label.Name)).Group()
            }
            $group.Name = 'Linked group'
            $group.Rotation = 27
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
}

$hash = (Get-FileHash -LiteralPath $source).Hash
$previous = $env:AAW_SLIDES_EXE
try {
    if ($Cli) { $env:AAW_SLIDES_EXE = $Cli }
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $root $Edge 'group-linked-ungroup'
    if ($LASTEXITCODE -ne 0) { throw '跨组连线移动和取消组合验收失败' }
} finally { $env:AAW_SLIDES_EXE = $previous }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收源文件被改写' }
$result = $result | ConvertFrom-Json

function Assert-Port($Connector, [string]$End, [string]$Shape, [int]$Site) {
    if ($End -eq 'Begin') {
        $actual = $Connector.BeginConnectedShape.Name
        $index = $Connector.BeginConnectionSite
    } else {
        $actual = $Connector.EndConnectedShape.Name
        $index = $Connector.EndConnectionSite
    }
    if ($actual -ne $Shape -or $index -ne $Site) { throw "PowerPoint 的 $End 绑定不符：$actual/$index" }
}

$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    foreach ($page in 1..2) {
        $shapes = $deck.Slides.Item($page).Shapes
        if ($shapes.Count -ne 5) { throw 'PowerPoint 重开后的对象数量不符' }
        $label = $shapes.Item('Rich label').TextFrame.TextRange
        if ($label.Text -ne 'Keep these words' -or $label.Characters(6, 5).Font.Bold -ne -1 -or
            $label.Characters(12, 5).Font.Color.RGB -ne 0x00109E) { throw '组合中的富文本被改写' }
        if ($page -eq 1) {
            $elbow = $shapes.Item('Grouped elbow').ConnectorFormat
            $curve = $shapes.Item('External curved line').ConnectorFormat
            Assert-Port $elbow Begin 'Inside port' 4
            Assert-Port $elbow End 'Outside port' 2
            Assert-Port $curve End 'Inside port' 1
            if ($curve.BeginConnected -ne 0) { throw '曲线的自由端被改写' }
        } else {
            $line = $shapes.Item('Native intermediate line')
            $curve = $shapes.Item('Dependent curved line').ConnectorFormat
            Assert-Port $line.ConnectorFormat Begin 'Inside port' 4
            Assert-Port $curve Begin 'Native intermediate line' 1
            Assert-Port $curve End 'Outside port' 2
            if ($line.ConnectionSiteCount -ne 2 -or $line.ConnectorFormat.EndConnected -ne 0) {
                throw '普通直线的自由端或连接点被改写'
            }
        }
    }
    $result | ConvertTo-Json -Depth 7 -Compress
} finally { $deck.Close() }
