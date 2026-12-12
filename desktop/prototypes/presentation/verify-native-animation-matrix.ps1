param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$DesktopExecutable,
    [string]$Identifier = 'com.aaw.cordis-smoke.animation-matrix',
    [string]$Origin = 'http://localhost:1420'
)
$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Path $OutputDirectory -Force).FullName
$fixture = Join-Path $directory 'PowerPoint 对象动画目录.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
$expectations = [System.Collections.Generic.List[object]]::new()
try {
    $directions = @(1..53 | Where-Object { $_ -ne 52 })
    $emphasis = @(52) + @(54..82)
    foreach ($phase in 0, -1, 1) {
        $presets = if ($phase -eq 1) { $emphasis } else { $directions }
        foreach ($preset in $presets) {
            $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
            $shape = $slide.Shapes.AddShape(1, 80, 90, 180, 100)
            $shape.TextFrame.TextRange.Text = "ABCD"
            $effect = $slide.TimeLine.MainSequence.AddEffect($shape, $preset, 0, 1)
            if ($phase -eq -1) { $effect.Exit = -1 }
            $expectations.Add(@{ Preset = $preset; Exit = [int]$effect.Exit })
        }
    }
    $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
    $null = $slide.Shapes.AddShape(1, 120, 90, 180, 100)
    $deck.SaveAs($fixture, 24)
} finally { $deck.Close() }

$paneRun = node (Join-Path $PSScriptRoot 'verify-native-presentation.cjs') $DesktopExecutable $fixture $Identifier $Origin --animation-pane
if ($LASTEXITCODE) { throw 'Desktop 动画窗格验收失败' }
$pane = @($paneRun)[-1] | ConvertFrom-Json
$deck = $app.Presentations.Open($pane.sample, -1, 0, 0)
try {
    $effects = $deck.Slides.Item($deck.Slides.Count).TimeLine.MainSequence
    if ($effects.Count -ne 4) { throw '动画窗格保存效果数量不符' }
    $expectedTypes = @(61, 10, 10, 10)
    for ($i = 1; $i -le 4; $i++) {
        $effect = $effects.Item($i)
        if ($effect.EffectType -ne $expectedTypes[$i-1] -or ($effect.Exit -eq -1) -ne ($i -eq 3)) {
            throw "动画窗格重排顺序不符 $i"
        }
    }
    if ([Math]::Abs($effects.Item(2).Timing.Duration - 1.25) -gt 0.001 -or
        [Math]::Abs($effects.Item(4).Timing.Duration - $pane.durationMs / 1000) -gt 0.001) {
        throw '动画窗格时间轴写回不符'
    }
} finally { $deck.Close() }

$editRun = node (Join-Path $PSScriptRoot 'verify-native-presentation.cjs') $DesktopExecutable $fixture $Identifier $Origin --animation-edit-regression
if ($LASTEXITCODE) { throw 'Desktop 动画替换回归失败' }
$edited = (@($editRun)[-1] | ConvertFrom-Json).sample
$zip = [IO.Compression.ZipFile]::OpenRead($edited)
try {
    $reader = [IO.StreamReader]::new($zip.GetEntry('ppt/slides/slide1.xml').Open())
    try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
    if ($xml.GetElementsByTagName('p:bldP').Count -ne 5) { throw '删除动画后构建组数量不符' }
} finally { $zip.Dispose() }
$deck = $app.Presentations.Open($edited, -1, 0, 0)
try {
    $seq = $deck.Slides.Item(1).TimeLine.MainSequence
    if ($seq.Count -ne 5) { throw '替换后效果数量不符' }
    foreach ($index in 2, 3) {
        $effect = $seq.Item($index)
        if ($effect.EffectType -ne 27 -or $effect.EffectInformation.TextUnitEffect -ne 1) {
            throw '颜色显现未按字播放'
        }
    }
    foreach ($index in 4, 5) {
        $effect = $seq.Item($index)
        if ($effect.EffectType -ne 44 -or $effect.Timing.Decelerate -ne 1) {
            throw '旋转进入减速不符'
        }
    }
} finally { $deck.Close() }

$run = node (Join-Path $PSScriptRoot 'verify-native-presentation.cjs') $DesktopExecutable $fixture $Identifier $Origin --animation-catalog
if ($LASTEXITCODE) { throw '原生 Desktop 动画目录联跑失败' }
$result = @($run)[-1] | ConvertFrom-Json
if ($result.imported -ne $expectations.Count -or $result.paths.Count -ne 64 -or $result.added -ne 3) {
    throw '原生 Desktop 动画目录覆盖数量不符'
}
$deck = $app.Presentations.Open($result.sample, -1, 0, 0)
try {
    if ($deck.Slides.Count -ne ($expectations.Count + 1)) { throw 'PowerPoint 重开的动画目录页数不符' }
    for ($i = 1; $i -le $expectations.Count; $i++) {
        $actual = $deck.Slides.Item($i).TimeLine.MainSequence.Item(1)
        $expected = $expectations[$i - 1]
        if ($actual.EffectType -ne $expected.Preset -or $actual.Exit -ne $expected.Exit) {
            throw "PowerPoint 重开的原生效果不符，幻灯片 $i"
        }
    }
    $first = $deck.Slides.Item(1).TimeLine.MainSequence
    $added = @(15, 15, 81)
    for ($i = 0; $i -lt $added.Count; $i++) {
        $effect = $first.Item($i + 2)
        if ($effect.EffectType -ne $added[$i] -or ($effect.Exit -eq -1) -ne ($i -eq 1) -or
            [Math]::Abs($effect.Timing.Duration - 0.75) -gt 0.001) {
            throw "PowerPoint 重开的新增效果或时长不符，序号 $i，实际 $($effect.Timing.Duration)"
        }
    }
    $paths = $deck.Slides.Item($deck.Slides.Count).TimeLine.MainSequence
    if ($paths.Count -ne $result.paths.Count) { throw 'PowerPoint 重开的动作路径数量不符' }
    for ($i = 1; $i -le $paths.Count; $i++) {
        if ($paths.Item($i).EffectType -ne $result.paths[$i - 1].officeId) {
            throw "PowerPoint 重开的动作路径预设不符，序号 $i"
        }
    }
} finally { $deck.Close() }
[ordered]@{ sample = $result.sample; fixture = $fixture; imported = $result.imported; paths = $result.paths.Count; added = $result.added } |
    ConvertTo-Json -Compress
