param([Parameter(Mandatory)][string]$Sample, [Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$source = (Resolve-Path -LiteralPath $Sample).Path
$sourceHash = (Get-FileHash -LiteralPath $source).Hash
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$fixture = Join-Path $dir (Split-Path -Leaf $source)
Copy-Item -LiteralPath $source -Destination $fixture
$powerpoint = New-Object -ComObject PowerPoint.Application
$deck = $powerpoint.Presentations.Open($fixture, 0, 0, 0)
try {
    $title = $deck.Slides.Item(2).Shapes.Item(2)
    if ($deck.Slides.Count -ne 3 -or $title.TextFrame.TextRange.Text -ne '本周交付') {
        throw '请使用第二页第二个形状为「本周交付」的三页项目复盘样本'
    }
    $sameName = $title.Name
    $color = $title.TextFrame.TextRange.Font.Color.RGB
    $duplicate = $deck.Slides.Item(3).Shapes.AddTextbox(1, 120, 390, 300, 40)
    $duplicate.Name = $sameName
    $duplicate.TextFrame.TextRange.Text = '本周交付'
    $deck.Save()
    foreach ($index in 1..3) {
        $deck.Slides.Item($index).Export((Join-Path $dir "reference-$index.png"), 'PNG', 1280, 720)
    }
} finally { $deck.Close() }

$fixtureHash = (Get-FileHash -LiteralPath $fixture).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $fixture $dir $edge agent
if ($LASTEXITCODE) { throw '真实 Agent 批注验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $sourceHash -or
    (Get-FileHash -LiteralPath $fixture).Hash -ne $fixtureHash) {
    throw '原件或待验收副本发生变化'
}
$result = $result | ConvertFrom-Json
$saved = Join-Path $result.work (Split-Path -Leaf $fixture)
$deck = $powerpoint.Presentations.Open($saved, -1, 0, 0)
try {
    $edited = $deck.Slides.Item(1).Shapes.Item(2)
    $third = $deck.Slides.Item(3).Shapes
    $unchanged = $third.Item($third.Count)
    if ($edited.Name -ne $sameName -or $edited.TextFrame.TextRange.Text -ne '本周已完成交付' -or
        $edited.TextFrame.TextRange.Font.Color.RGB -ne $color -or $unchanged.Name -ne $sameName -or
        $unchanged.TextFrame.TextRange.Text -ne '本周交付') {
        throw 'PowerPoint 重开后目标文字、字色或同名对照对象不符'
    }
} finally { $deck.Close() }
$result | Add-Member -NotePropertyName nativeReopened -NotePropertyValue $true
$result | ConvertTo-Json -Depth 4 | Set-Content (Join-Path $dir 'agent-verification.json') -Encoding utf8NoBOM
$result | ConvertTo-Json -Depth 4
