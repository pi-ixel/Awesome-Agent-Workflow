param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$Effect,[switch]$Playback,[switch]$Sound)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '转场验收.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
if ($Sound) {
    node (Join-Path $PSScriptRoot 'verify-media-fixtures.cjs') $dir $edge standard
    if ($LASTEXITCODE) { throw '无法生成转场声源文件' }
    $newWave = Join-Path $dir '转场 & 新.wav'
    $bytes = [IO.File]::ReadAllBytes((Join-Path $dir 'sample.wav'))
    $bytes[$bytes.Length - 2] = $bytes[$bytes.Length - 2] -bxor 1
    [IO.File]::WriteAllBytes($newWave, $bytes)
}
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    foreach ($title in '带转场的第一页', '没有转场的第二页') {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $shape = $slide.Shapes.AddTextbox(1, 50, 100, 400, 60)
        $shape.TextFrame.TextRange.Text = $title
    }
    $transition = $deck.Slides.Item(1).SlideShowTransition
    $transition.EntryEffect = 1793 # ppEffectFade
    $transition.Duration = 1.75
    $transition.AdvanceOnClick = 0
    $transition.AdvanceOnTime = -1
    $transition.AdvanceTime = 3.25
    if ($Playback) {
        $transition.AdvanceTime = 0.9
        $deck.Slides.Item(2).SlideShowTransition.Hidden = -1
        foreach ($item in @(
            @{ Title = '黑场淡入'; Effect = 1793 },
            @{ Title = '往右推进'; Effect = 3854 },
            @{ Title = '向上擦除'; Effect = 2818 },
            @{ Title = '直接切换'; Effect = 257 }
        )) {
            $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
            $shape = $slide.Shapes.AddTextbox(1, 50, 100, 400, 60)
            $shape.TextFrame.TextRange.Text = $item.Title
            $slide.SlideShowTransition.EntryEffect = $item.Effect
            $slide.SlideShowTransition.Duration = 1.2
            $slide.SlideShowTransition.AdvanceOnClick = -1
            $slide.SlideShowTransition.AdvanceOnTime = 0
        }
    }
    if ($Sound) {
        $wave = Join-Path $dir 'sample.wav'
        $transition.SoundEffect.ImportFromFile($wave)
        $transition.LoopSoundUntilNext = -1
        $transition.AdvanceOnTime = 0
        $stop = $deck.Slides.Add(3, 12)
        $stop.SlideShowTransition.SoundEffect.Type = 1 # ppSoundStopPrevious
        $single = $deck.Slides.Add(4, 12)
        $single.SlideShowTransition.SoundEffect.ImportFromFile($wave)
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $source).Hash
$mode = if ($Sound) { 'slide-transition-sound' } elseif ($Playback) { 'slide-show-playback' } elseif ($Effect) { 'slide-transition-effect' } else { 'slide-transition' }
$output = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
if ($LASTEXITCODE) { throw '转场界面与 CLI 验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件发生变化' }
$result = $output | ConvertFrom-Json
if ($Sound) {
    $saved = $app.Presentations.Open($result.saved, -1, 0, 0)
    try {
        $first = $saved.Slides.Item(1).SlideShowTransition
        $stop = $saved.Slides.Item(2).SlideShowTransition
        $imported = $saved.Slides.Item(3).SlideShowTransition
        $loop = $saved.Slides.Item(4).SlideShowTransition
        if ($first.SoundEffect.Type -ne 2 -or $first.LoopSoundUntilNext -ne 0 -or
            [Math]::Abs($first.Duration - 2.5) -gt 0.01 -or
            $stop.SoundEffect.Type -ne 1 -or $imported.SoundEffect.Type -ne 2 -or
            $first.SoundEffect.Name -ne '转场 & 新.wav' -or
            $imported.SoundEffect.Name -ne '转场 & 新.wav' -or
            $imported.LoopSoundUntilNext -ne -1 -or
            $loop.SoundEffect.Type -ne 2 -or $loop.LoopSoundUntilNext -ne -1) {
            throw 'PowerPoint 重开未读回原有和新增的转场声音'
        }
    } finally { $saved.Close() }
    function Read-AudioHashes($path) {
        $zip = [IO.Compression.ZipFile]::OpenRead($path)
        try {
            foreach ($entry in $zip.Entries | Where-Object FullName -like 'ppt/media/*.wav') {
                $stream = $entry.Open()
                try { (Get-FileHash -InputStream $stream).Hash } finally { $stream.Dispose() }
            }
        } finally { $zip.Dispose() }
    }
    $before = @(Read-AudioHashes $source)
    $expected = @($before + (Get-FileHash -LiteralPath $newWave).Hash | Sort-Object)
    if (!$before.Count -or ($expected -join ',') -ne ((Read-AudioHashes $result.saved | Sort-Object) -join ',')) {
        throw '保存后的转场音频缺失、重复或字节变化'
    }
    "转场音频播放、循环、停止和 PowerPoint 重开通过。$($result.saved)"
    return
}

if ($Playback) {
    if ($result.hash.ToUpperInvariant() -ne $hash) { throw '放映修改了演示文件' }
    Write-Output "幻灯片放映已通过。截图 $($result.screenshot)"
    return
}

if ($Effect) {
    $saved = $app.Presentations.Open($result.saved, -1, 0, 0)
    try {
        $first = $saved.Slides.Item(1).SlideShowTransition
        $second = $saved.Slides.Item(2).SlideShowTransition
        if ($first.EntryEffect -ne 1793 -or $first.AdvanceOnClick -ne 0 -or $first.AdvanceOnTime -ne -1 -or
            [Math]::Abs($first.Duration - 2.35) -gt 0.01 -or [Math]::Abs($first.AdvanceTime - 3.25) -gt 0.01) {
            throw 'PowerPoint 重开后首张转场时长或换页设置不正确'
        }
        if ($second.EntryEffect -ne 3849 -or [Math]::Abs($second.Duration - 1.4) -gt 0.01) {
            throw 'PowerPoint 未读取到第二张新增的淡入淡出和时长'
        }
    } finally { $saved.Close() }
    Write-Output "PowerPoint 已重开 $($result.saved)，读回 2.35 秒及 1.4 秒转场时长。"
    return
}

function Read-TransitionXml($path) {
    $archive = [IO.Compression.ZipFile]::OpenRead($path)
    try {
        $reader = [IO.StreamReader]::new($archive.GetEntry('ppt/slides/slide1.xml').Open())
        try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $transition = $xml.SelectSingleNode("/*[local-name()='sld']//*[local-name()='transition']")
        if (!$transition) { throw '验收样本缺少转场节点' }
        return $transition.ParentNode.SelectNodes(".//*[local-name()='transition']") |
            ForEach-Object {
                $_.RemoveAttribute('advClick')
                $_.RemoveAttribute('advTm')
                $_.OuterXml
            }
    } finally { $archive.Dispose() }
}
if (((Read-TransitionXml $source) -join "`n") -cne ((Read-TransitionXml $result.saved) -join "`n")) {
    throw '原生转场节点中，换页以外的属性或特效发生变化'
}
$saved = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $slide = $saved.Slides.Item(1)
    $transition = $slide.SlideShowTransition
    if ($transition.EntryEffect -ne 1793 -or $transition.AdvanceOnClick -ne -1 -or
        $transition.AdvanceOnTime -ne -1 -or [Math]::Abs($transition.Duration - 1.75) -gt 0.01 -or
        [Math]::Abs($transition.AdvanceTime - 4.2) -gt 0.01) {
        throw 'PowerPoint 重开后转场设置改变'
    }
    $added = $saved.Slides.Item(2).SlideShowTransition
    if ($added.AdvanceOnClick -ne -1 -or $added.AdvanceOnTime -ne -1 -or
        [Math]::Abs($added.AdvanceTime - 2.8) -gt 0.01) {
        throw 'PowerPoint 未读取到新增的换页计时'
    }
    if ($slide.Shapes.Item(1).TextFrame.TextRange.Text -cne '修改后的正文') {
        throw 'PowerPoint 重开后未读取到已保存的正文'
    }
} finally { $saved.Close() }
Write-Output "PowerPoint 已重开 $($result.saved)，正文修改与转场设置一致。"
