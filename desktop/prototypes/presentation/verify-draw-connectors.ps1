param(
    [switch]$Dense,
    [string]$Desktop,
    [string]$Identifier,
    [string]$Origin = "http://localhost:1420",
    [string]$Edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
)
$ErrorActionPreference = "Stop"
$folder = New-Item -ItemType Directory -Path (Join-Path $env:TEMP ("aaw-ports-" + [guid]::NewGuid()))
$fixture = Join-Path $folder.FullName "ports.pptx"
$app = New-Object -ComObject PowerPoint.Application
$doc = $app.Presentations.Add(0)
try {
    $slide = $doc.Slides.Add(1, 12)
    $slide.Shapes.AddShape(1, 60, 90, 120, 80) | Out-Null
    $slide.Shapes.AddShape(9, 510, 260, 140, 100) | Out-Null
    if ($Dense) {
        for ($i = 2; $i -lt 500; $i++) {
            $slide.Shapes.AddShape(1, ($i % 25)*37, [math]::Floor($i/25)*26, 26, 18) | Out-Null
        }
    }
    $doc.SaveAs($fixture, 24)
} finally { $doc.Close() }
if ($Desktop) {
    if (!$Identifier) { throw "需要隔离 Desktop 的应用标识" }
    $result = node "$PSScriptRoot/verify-native-presentation.cjs" $Desktop $fixture $Identifier $Origin --draw-connectors
} else {
    $result = node "$PSScriptRoot/verify-desktop-editor.cjs" $fixture $Edge --draw-connectors
}
if ($LASTEXITCODE) { throw "绘制失败 $result" }
if ($Dense) { $result; return }
$sample = ($result | Where-Object { $_ -like "connector roundtrip *" }) -replace "^connector roundtrip ", ""
$doc = $app.Presentations.Open($sample, -1, 0, 0)
try {
    $shapes = $doc.Slides.Item(1).Shapes
    $lines = @($shapes | Where-Object { $_.Connector -eq -1 })
    if ($lines.Count -lt 11 -or !$lines[1].ConnectorFormat.BeginConnected -or $lines[1].ConnectorFormat.EndConnected) {
        throw "单端绑定不正确"
    }
    for ($i = 0; $i -lt 9; $i++) {
        $line = $lines[$i + 2]
        $link = $line.ConnectorFormat
        if ($link.Type -ne (1 + [Math]::Floor($i / 3)) -or
            $link.BeginConnectedShape.Id -ne $shapes.Item(1).Id -or
            $link.EndConnectedShape.Id -ne $shapes.Item(2).Id -or
            $line.Line.BeginArrowheadStyle -ne (1 + [int](($i % 3) -eq 2)) -or
            $line.Line.EndArrowheadStyle -ne (1 + [int](($i % 3) -ne 0))) {
            throw "连接符 $i 的对象或箭头与原始选择不符"
        }
    }
    $width = $lines[0].Width
    $shapes.Item(2).IncrementLeft(60)
    if ([Math]::Abs($lines[0].Width - $width - 60) -gt 0.1) { throw "移动目标后连线未跟随" }
    Write-Output "PowerPoint verified 9 variants, free endpoint and movement: $sample"
} finally { $doc.Saved = -1; $doc.Close() }
