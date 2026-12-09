param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$Remove, [switch]$Autoplay, [switch]$ShowPlayback, [switch]$StartDelay, [switch]$ClickDelay, [switch]$Large, [switch]$Mpeg4, [switch]$Mp3, [switch]$QuickTime, [switch]$Webm, [switch]$Aac, [string]$Ffmpeg = 'ffmpeg')
$ErrorActionPreference = 'Stop'
if (@($Remove, $Autoplay, $ShowPlayback, $StartDelay, $ClickDelay, $Large, $Mpeg4, $Mp3, $QuickTime, $Webm, $Aac).Where({ $_ }).Count -gt 1) { throw '请选择一个媒体验收模式' }
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$fixtureMode = if ($Mpeg4) { 'mpeg4' } else { 'standard' }
node (Join-Path $PSScriptRoot 'verify-media-fixtures.cjs') $dir $edge $fixtureMode
if ($LASTEXITCODE) { throw '无法生成用于测试的内嵌媒体' }
if ($QuickTime -or $Webm) {
    $videoExtension = if ($QuickTime) { 'mov' } else { 'webm' }
    $settings = if ($QuickTime) {
        @('-c:v','copy','-c:a','aac','-movflags','+faststart')
    } else {
        @('-c:v','libvpx-vp9','-deadline','realtime','-cpu-used','6','-pix_fmt','yuv420p','-c:a','libopus')
    }
    & $Ffmpeg -hide_banner -loglevel error -i (Join-Path $dir 'sample.mp4') -i (Join-Path $dir 'sample.wav') -map '0:v:0' -map '1:a:0' @settings -shortest -f $videoExtension (Join-Path $dir "sample.$videoExtension")
    if ($LASTEXITCODE) { throw "无法生成 $videoExtension 测试文件" }
    & $Ffmpeg -hide_banner -loglevel error -i (Join-Path $dir 'sample.wav') -c:a aac -movflags '+faststart' -f ipod (Join-Path $dir 'sample.m4a')
    if ($LASTEXITCODE) { throw '无法生成 AAC 音频对照样本' }
    Copy-Item -LiteralPath (Join-Path $dir 'sample.mp4') -Destination (Join-Path $dir "video-renamed.$videoExtension")
    Copy-Item -LiteralPath (Join-Path $dir 'sample.mp4') -Destination (Join-Path $dir 'video-renamed.m4a')
}
if ($Aac) {
    & $Ffmpeg -hide_banner -loglevel error -i (Join-Path $dir 'sample.wav') -c:a aac -f adts (Join-Path $dir 'sample.aac')
    if ($LASTEXITCODE) { throw '无法生成 ADTS 音频样本' }
    Copy-Item -LiteralPath (Join-Path $dir 'sample.mp4') -Destination (Join-Path $dir 'sample.m4v')
    Copy-Item -LiteralPath (Join-Path $dir 'sample.mp4') -Destination (Join-Path $dir 'video-renamed.aac')
}
if ($Mp3) {
    Copy-Item -LiteralPath (Join-Path $dir 'sample.mp4') -Destination (Join-Path $dir 'sample.m4v')
    Copy-Item -LiteralPath (Join-Path $dir 'sample.mp4') -Destination (Join-Path $dir 'video-renamed.mp3')
    $env:AAW_VERIFY_MP3_INPUT = Join-Path $dir 'sample.wav'
    $env:AAW_VERIFY_MP3_OUTPUT = Join-Path $dir 'sample.mp3'
    [IO.File]::WriteAllBytes($env:AAW_VERIFY_MP3_OUTPUT, [byte[]]@())
    $command = @'
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$storage = [Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
$profile = [Windows.Media.MediaProperties.MediaEncodingProfile,Windows.Media.MediaProperties,ContentType=WindowsRuntime]
$transcoder = [Windows.Media.Transcoding.MediaTranscoder,Windows.Media.Transcoding,ContentType=WindowsRuntime]
$preparedType = [Windows.Media.Transcoding.PrepareTranscodeResult,Windows.Media.Transcoding,ContentType=WindowsRuntime]
$methods = [System.WindowsRuntimeSystemExtensions].GetMethods().Where({ $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 })
$operation = $methods.Where({ $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' }, 'First')[0]
$progress = $methods.Where({ $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncActionWithProgress`1' }, 'First')[0]
function Receive([object]$async,[Type]$type) {
    $operation.MakeGenericMethod($type).Invoke($null,@($async)).GetAwaiter().GetResult()
}
$source = Receive ($storage::GetFileFromPathAsync($env:AAW_VERIFY_MP3_INPUT)) $storage
$target = Receive ($storage::GetFileFromPathAsync($env:AAW_VERIFY_MP3_OUTPUT)) $storage
$quality = [Windows.Media.MediaProperties.AudioEncodingQuality,Windows.Media.MediaProperties,ContentType=WindowsRuntime]::Medium
$prepared = Receive ($transcoder::new().PrepareFileTranscodeAsync($source,$target,$profile::CreateMp3($quality))) $preparedType
if (!$prepared.CanTranscode) { throw "MP3 encoding failed: $($prepared.FailureReason)" }
$null = $progress.MakeGenericMethod([double]).Invoke($null,@($prepared.TranscodeAsync())).GetAwaiter().GetResult()
'@
    try {
        & powershell.exe -NoLogo -NoProfile -NonInteractive -Command $command
        if ($LASTEXITCODE) { throw 'Windows 未能生成测试 MP3' }
    } finally {
        Remove-Item Env:AAW_VERIFY_MP3_INPUT,Env:AAW_VERIFY_MP3_OUTPUT
    }
}

$file = Join-Path $dir '内嵌媒体.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $video = $slide.Shapes.AddMediaObject2((Join-Path $dir 'sample.mp4'), 0, -1, 50, 52, 330, 187)
    $video.Name = '内嵌视频'
    $video.MediaFormat.StartPoint = 350
    $video.MediaFormat.EndPoint = 1350
    $video.MediaFormat.Volume = 0.35
    $audio = $slide.Shapes.AddMediaObject2((Join-Path $dir 'sample.wav'), 0, -1, 450, 52, 132, 132)
    $audio.Name = '内嵌音频'
    $audio.MediaFormat.StartPoint = 200
    $audio.MediaFormat.EndPoint = 1200
    $audio.MediaFormat.Muted = -1
    $audio.AnimationSettings.PlaySettings.LoopUntilStopped = -1
    $linked = $slide.Shapes.AddMediaObject2((Join-Path $dir 'sample.wav'), -1, 0, 670, 52, 132, 132)
    $linked.Name = '链接音频'
    if ($Remove) {
        $removedIds = @($video.Id, $audio.Id)
        $duplicate = $slide.Duplicate()
        $next = $duplicate.Item(1)
        $next.Shapes.Item(3).Delete()
        $next.Shapes.Item(2).Delete()
        $caption = $slide.Shapes.AddTextbox(1, 40, 300, 380, 60)
        $caption.Name = '保留的动画'
        $caption.TextFrame.TextRange.Text = '保留的动画'
        $null = $slide.TimeLine.MainSequence.AddEffect($caption, 1, 0, 1)
    } elseif ($StartDelay -or $ClickDelay) {
        $effect = $slide.TimeLine.MainSequence.AddEffect($video, 83, 0, 3)
        $effect.Timing.TriggerDelayTime = 0.2
        if ($ClickDelay) {
            $sequences = $slide.TimeLine.InteractiveSequences
            for ($i = 1; $i -le $sequences.Count; $i++) {
                $sequence = $sequences.Item($i)
                for ($j = 1; $j -le $sequence.Count; $j++) {
                    $click = $sequence.Item($j)
                    if ($click.Shape.Id -eq $video.Id) {
                        $click.Timing.TriggerDelayTime = 0.47
                    }
                }
            }
        }
        $caption = $slide.Shapes.AddTextbox(1, 40, 300, 380, 60)
        $caption.Name = '保留的动画'
        $null = $slide.TimeLine.MainSequence.AddEffect($caption, 1, 0, 1)
        $null = $deck.Slides.Add(2, 12)
    } elseif ($ShowPlayback) {
        $duplicate = $slide.Duplicate()
        $manual = $duplicate.Item(1)
        $sequences = $manual.TimeLine.InteractiveSequences
        for ($i = 1; $i -le $sequences.Count; $i++) {
            $sequence = $sequences.Item($i)
            for ($j = 1; $j -le $sequence.Count; $j++) {
                $click = $sequence.Item($j)
                if ($click.Shape.Name -eq $video.Name) {
                    $click.Timing.TriggerDelayTime = 0.45
                }
            }
        }
        $movie = $slide.TimeLine.MainSequence.AddEffect($video, 83, 0, 2)
        $movie.Timing.TriggerDelayTime = 0.35
        $null = $slide.TimeLine.MainSequence.AddEffect($audio, 83, 0, 2)
        $middle = $deck.Slides.Add(2, 12)
        $middle.Shapes.AddTextbox(1, 50, 58, 380, 60).TextFrame.TextRange.Text = '无媒体页'
    } elseif ($Autoplay) {
        $duplicate = $slide.Duplicate()
        $next = $duplicate.Item(1)
        $null = $next.TimeLine.MainSequence.AddEffect($next.Shapes.Item(1), 83, 0, 3)
        $null = $next.TimeLine.MainSequence.AddEffect($next.Shapes.Item(2), 83, 0, 2)
        $caption = $slide.Shapes.AddTextbox(1, 40, 300, 380, 60)
        $caption.Name = '保留的动画'
        $caption.TextFrame.TextRange.Text = '保留的动画'
        $null = $slide.TimeLine.MainSequence.AddEffect($caption, 1, 0, 1)
    } else {
        $next = $deck.Slides.Add(2, 12)
        $next.Shapes.AddTextbox(1, 50, 58, 380, 60).TextFrame.TextRange.Text = '下一页'
    }
    $deck.SaveAs($file, 24)
} finally { $deck.Close() }

Add-Type -AssemblyName System.IO.Compression.FileSystem
if ($Large) {
    $padding = 68MB
    $buffer = [byte[]]::new(1MB)
    $package = [IO.Compression.ZipFile]::Open($file, [IO.Compression.ZipArchiveMode]::Update)
    try {
        foreach ($kind in 'mp4','wav') {
            $entry = $package.Entries | Where-Object { $_.FullName -like "ppt/media/*.$kind" } | Select-Object -First 1
            if (!$entry) { throw "缺少 $kind 媒体部件" }
            $name = $entry.FullName
            $entry.Delete()
            $compression = if ($kind -eq 'mp4') { 'NoCompression' } else { 'Optimal' }
            $entry = $package.CreateEntry($name, [IO.Compression.CompressionLevel]$compression)
            $source = [IO.File]::ReadAllBytes((Join-Path $dir "sample.$kind"))
            $stream = $entry.Open()
            try {
                if ($kind -eq 'wav') {
                    [BitConverter]::GetBytes([uint32]($source.Length + $padding - 8)).CopyTo($source, 4)
                    [BitConverter]::GetBytes([uint32]($source.Length + $padding - 44)).CopyTo($source, 40)
                    $stream.Write($source, 0, $source.Length)
                } else {
                    $stream.Write($source, 0, $source.Length)
                    $size = [BitConverter]::GetBytes([uint32]($padding + 8))
                    [Array]::Reverse($size)
                    $stream.Write($size, 0, 4)
                    $tag = [Text.Encoding]::ASCII.GetBytes('free')
                    $stream.Write($tag, 0, 4)
                }
                for ($i = 0; $i -lt $padding; $i += $buffer.Length) {
                    $stream.Write($buffer, 0, $buffer.Length)
                }
            } finally { $stream.Dispose() }
        }
    } finally { $package.Dispose() }
}
function Media-Manifest([string]$path) {
    $parts = @{}
    $zip = [IO.Compression.ZipFile]::OpenRead($path)
    try {
        foreach ($item in $zip.Entries) {
            if ($item.FullName -notlike 'ppt/media/*') { continue }
            $stream = $item.Open()
            try { $parts[$item.FullName] = (Get-FileHash -InputStream $stream).Hash } finally { $stream.Dispose() }
        }
    } finally { $zip.Dispose() }
    return $parts
}
$before = (Get-FileHash -LiteralPath $file).Hash
$manifest = Media-Manifest $file
$mode = if ($ShowPlayback) { 'media-show-playback' } elseif ($Remove) { 'media-remove' } elseif ($Autoplay) { 'media-autoplay' } elseif ($StartDelay) { 'media-start-delay' } elseif ($ClickDelay) { 'media-click-delay' } elseif ($Large) { 'media-large' } elseif ($Mpeg4) { 'media-mpeg4' } elseif ($Mp3) { 'media-mp3' } elseif ($QuickTime) { 'media-mov' } elseif ($Webm) { 'media-webm' } elseif ($Aac) { 'media-aac' } else { 'media' }
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dir $edge $mode
if ($LASTEXITCODE) { throw '画布内嵌媒体验收失败' }
if ((Get-FileHash -LiteralPath $file).Hash -ne $before) { throw '验收原件被改写' }
$result = $result | ConvertFrom-Json
$edited = Join-Path $result.work (Split-Path -Leaf $file)
if ($ShowPlayback) {
    if ((Get-FileHash -LiteralPath $edited).Hash -ne $before) { throw '放映改变了文稿内容' }
    "放映双媒体、点击延迟和播放地址释放通过。截图 $($result.screenshot)"
    return
}

if ($Large) {
    if ((Get-FileHash -LiteralPath $edited).Hash -ne $before) { throw '播放大媒体时改变了文稿内容' }
    "大媒体预览通过。MP4 $($result.videoBytes) 字节，WAV $($result.audioBytes) 字节。"
    return
}
$after = Media-Manifest $edited
if ($Mpeg4 -or $Mp3 -or $QuickTime -or $Webm -or $Aac) {
    $audioExtension = if ($Mp3) { 'mp3' } elseif ($Aac) { 'aac' } else { 'm4a' }
    $videoExtension = if ($QuickTime) { 'mov' } elseif ($Webm) { 'webm' } else { 'm4v' }
    foreach ($extension in $audioExtension,$videoExtension) {
        $digest = (Get-FileHash -LiteralPath (Join-Path $dir "sample.$extension")).Hash
        $parts = @($after.Keys | Where-Object { $_ -like "*.$extension" })
        if ($parts.Count -ne 1 -or $after[$parts[0]] -ne $digest) { throw "未共享原始 $extension 字节" }
    }
    $deck = $app.Presentations.Open($edited, -1, 0, 0)
    try {
        $first = $deck.Slides.Item(1).Shapes
        $second = $deck.Slides.Item(2).Shapes
        $video = $second.Item(2)
        $audio = $second.Item('新增 ' + $audioExtension.ToUpperInvariant())
        if ($video.MediaFormat.Length -lt 1900 -or $audio.MediaFormat.Length -lt 1800 -or
            $first.Item('内嵌视频').MediaFormat.Length -ne $video.MediaFormat.Length -or
            $first.Item('内嵌音频').MediaFormat.Length -ne $audio.MediaFormat.Length -or
            $audio.MediaFormat.StartPoint -ne 0 -or [Math]::Abs($audio.MediaFormat.EndPoint - 1100) -gt 100) {
            throw 'PowerPoint 重开时内嵌音视频或剪裁参数不符'
        }
        if (($QuickTime -or $Webm) -and ([Math]::Abs($video.MediaFormat.EndPoint - 1050) -gt 30 -or
            [Math]::Abs(($video.Width / $video.Height) - (180 / 320)) -gt 0.01)) {
            throw "PowerPoint 重开时 $videoExtension 剪裁终点或竖屏比例不符"
        }
        [pscustomobject]@{Saved=$edited; AudioMs=$audio.MediaFormat.Length; VideoMs=$video.MediaFormat.Length; TrimEndMs=$audio.MediaFormat.EndPoint; VideoTrimEndMs=$video.MediaFormat.EndPoint; OriginalUnchanged=$true}|ConvertTo-Json
    } finally { $deck.Close() }
    return
}
if ($ClickDelay) {
    if ($after.Count -ne $manifest.Count) { throw '点击延迟改变了媒体部件数量' }
    foreach ($name in $manifest.Keys) {
        if ($after[$name] -ne $manifest[$name]) { throw "点击延迟改变了媒体部件 $name" }
    }
    $deck = $app.Presentations.Open($edited, -1, 0, 0)
    try {
        $first = $deck.Slides.Item(1)
        $mainSequence = $first.TimeLine.MainSequence
        if ($mainSequence.Count -ne 2 -or $mainSequence.Item(2).Shape.Name -ne '保留的动画' -or
            [Math]::Abs($mainSequence.Item(1).Timing.TriggerDelayTime - 0.2) -gt 0.01) {
            throw '点击延迟改动影响了开场延迟或相邻动画'
        }
        $sequences = $first.TimeLine.InteractiveSequences
        $verified = 0
        for ($i = 1; $i -le $sequences.Count; $i++) {
            $sequence = $sequences.Item($i)
            for ($j = 1; $j -le $sequence.Count; $j++) {
                $click = $sequence.Item($j)
                if ($click.Shape.Name -eq '内嵌视频') {
                    if ($click.Timing.TriggerType -ne 4 -or [Math]::Abs($click.Timing.TriggerDelayTime - 1.2) -gt 0.01) {
                        throw 'PowerPoint 重开后点击效果或延迟不符'
                    }
                    $verified++
                }
            }
        }
        if ($verified -ne 1) { throw 'PowerPoint 没有读到唯一的视频点击效果' }
        "$edited 已在 PowerPoint 重开并确认 1.2 秒点击触发延迟。"
    } finally { $deck.Close() }
    return
}
if ($StartDelay) {
    if ($after.Count -ne $manifest.Count) { throw '放映延迟改变了媒体部件数量' }
    foreach ($name in $manifest.Keys) {
        if ($after[$name] -ne $manifest[$name]) { throw "放映延迟改变了媒体部件 $name" }
    }
    $deck = $app.Presentations.Open($edited, -1, 0, 0)
    $window = $null
    try {
        $first = $deck.Slides.Item(1)
        $video = $first.Shapes.Item('内嵌视频')
        $sequence = $first.TimeLine.MainSequence
        if ($sequence.Count -ne 2 -or $sequence.Item(2).Shape.Name -ne '保留的动画' -or
            [Math]::Abs($sequence.Item(1).Timing.TriggerDelayTime - 1.2) -gt 0.01) {
            throw 'PowerPoint 重开后读回的放映延迟或动画不符'
        }
        $settings = $deck.SlideShowSettings
        $settings.ShowType = 2
        $settings.ShowWithAnimation = -1
        $window = $settings.Run()
        $window.View.GotoSlide(2)
        $window.View.GotoSlide(1)
        $watch = [Diagnostics.Stopwatch]::StartNew()
        do {
            Start-Sleep -Milliseconds 50
            $player = $window.View.Player($video.Id)
            $playing = $player.State -eq 0 -or $player.CurrentPosition -gt 400
            if ($playing -and $watch.ElapsedMilliseconds -lt 900) { throw '视频早于设定延迟开始播放' }
        } until ($playing -or $watch.ElapsedMilliseconds -ge 2500)
        if (!$playing) { throw '视频没有在设定延迟后播放' }
        "$edited 已在 PowerPoint 放映中验证延迟播放，首次观察到播放于 $($watch.ElapsedMilliseconds) ms。"
    } finally {
        if ($window) { try { $window.View.Exit() } catch {} }
        try { $deck.Close() } catch {}
    }
    return
}
if ($Autoplay) {
    if ($after.Count -ne $manifest.Count) { throw '自动播放修改改变了媒体部件数量' }
    foreach ($name in $manifest.Keys) {
        if ($after[$name] -ne $manifest[$name]) { throw "自动播放修改改变了媒体部件 $name" }
    }
    $deck = $app.Presentations.Open($edited, -1, 0, 0)
    $window = $null
    try {
        $first = $deck.Slides.Item(1)
        if ($first.TimeLine.MainSequence.Count -ne 1 -or
            $first.TimeLine.MainSequence.Item(1).Shape.Name -ne '保留的动画') {
            throw '调整自动播放时改变了原有动画'
        }
        $settings = $deck.SlideShowSettings
        $settings.ShowType = 2
        $settings.ShowWithAnimation = -1
        $window = $settings.Run()
        foreach ($number in 1,2) {
            $window.View.GotoSlide($number)
            $slide = $deck.Slides.Item($number)
            $videoId = $slide.Shapes.Item(1).Id
            $audioId = $slide.Shapes.Item(2).Id
            $watch = [Diagnostics.Stopwatch]::StartNew()
            $playing = $false
            do {
                Start-Sleep -Milliseconds 100
                $videoPlayer = $window.View.Player($videoId)
                $audioPlayer = $window.View.Player($audioId)
                if ($number -eq 2 -and ($videoPlayer.State -eq 0 -or $videoPlayer.CurrentPosition -gt 0)) {
                    throw '关掉自动播放后视频仍在放映时自动开始'
                }
                $playing = $audioPlayer.State -eq 0 -and
                    ($number -eq 2 -or $videoPlayer.State -eq 0 -or $videoPlayer.CurrentPosition -gt 650)
            } until ($playing -or $watch.ElapsedMilliseconds -ge 2200)
            if (!$playing) { throw "第 $number 页的自动播放没有触发" }
        }
    } finally {
        if ($window) { try { $window.View.Exit() } catch {} }
        try { $deck.Close() } catch {}
    }
    "$edited 已在 PowerPoint 放映中验证自动播放开关，两种媒体均通过。"
    return
}
if ($Remove) {
    $originalVideo = @($manifest.Keys | Where-Object { $_ -like '*.mp4' })
    if ($originalVideo.Count -ne 1 -or $after[$originalVideo[0]] -ne $manifest[$originalVideo[0]]) {
        throw '其他页面引用的原视频未保留'
    }
    if (@($after.Keys | Where-Object { $_ -like '*.wav' }).Count -ne 0) {
        throw '已无引用的内嵌音频仍在文稿中'
    }
    $zip = [IO.Compression.ZipFile]::OpenRead($edited)
    $reader = [IO.StreamReader]::new($zip.GetEntry('ppt/slides/slide1.xml').Open())
    try {
        [xml]$slideXml = $reader.ReadToEnd()
        foreach ($removedId in $removedIds) {
            if ($slideXml.SelectSingleNode("//*[@spid='$removedId']")) {
                throw "已删媒体的计时仍有引用 $removedId"
            }
        }
    } finally { $reader.Dispose(); $zip.Dispose() }
    $deck = $app.Presentations.Open($edited, -1, 0, 0)
    try {
        $first = $deck.Slides.Item(1)
        if ($first.Shapes.Count -ne 2 -or $first.Shapes.Item(1).Name -ne '链接音频' -or
            $first.Shapes.Item(2).Name -ne '保留的动画' -or
            $first.TimeLine.MainSequence.Count -ne 1 -or
            $first.TimeLine.MainSequence.Item(1).Shape.Name -ne '保留的动画') {
            throw '删除媒体后，其他对象或其动画发生了变化'
        }
        $retained = $deck.Slides.Item(2).Shapes.Item(1)
        if ($retained.Name -ne '内嵌视频' -or $retained.MediaFormat.EndPoint -ne 1350) {
            throw '共享视频无法重开或计时被改写'
        }
    } finally { $deck.Close() }
    "$edited 已通过 PowerPoint 重开，删除媒体的计时和无引用的音频已清理，独立动画与共享视频保持一致。"
    return
}
if ($after.Count -ne $manifest.Count + 4) { throw '新增音视频和海报的部件数量不匹配，或复制页未共享原部件' }
foreach ($name in $manifest.Keys) {
    if ($after[$name] -ne $manifest[$name]) { throw "媒体部件发生变化 $name" }
}
$deck = $app.Presentations.Open($edited, -1, 0, 0)
try {
    if ($deck.Slides.Count -ne 4) { throw '未保存复制的媒体页' }
    foreach ($i in 1,2) {
        $media = $deck.Slides.Item($i).Shapes
        $video = $media.Item(1)
        $audio = $media.Item(2)
        $expectedStart = if ($i -eq 1) { 0 } else { 250 }
        $expectedEnd = if ($i -eq 1) { $video.MediaFormat.Length } else { 1100 }
        if ($video.Name -ne '内嵌视频' -or $audio.Name -ne '内嵌音频' -or
            $video.MediaFormat.StartPoint -ne $expectedStart -or $video.MediaFormat.EndPoint -ne $expectedEnd -or
            [Math]::Abs($video.MediaFormat.Volume - 0.625) -gt 0.001 -or $video.MediaFormat.Muted -ne -1 -or
            $audio.MediaFormat.StartPoint -ne 200 -or $audio.MediaFormat.EndPoint -ne 1300 -or
            [Math]::Abs($audio.MediaFormat.Volume - 0.5) -gt 0.001 -or $audio.MediaFormat.Muted -ne 0 -or
            $audio.AnimationSettings.PlaySettings.LoopUntilStopped -ne 0 -or
            [Math]::Abs($video.Left - 165) -gt 0.01) {
            throw "第 $i 页的媒体属性或位置未正确写回"
        }
    }
    $added = $deck.Slides.Item(1).Shapes.Item(4)
    if ($added.Name -ne '验收 & 音频' -or $added.MediaFormat.Length -ne 2000 -or
        [Math]::Abs($added.MediaFormat.Volume - 0.8) -gt 0.001 -or
        [Math]::Abs($added.Left - 60) -gt 0.01) {
        throw 'PowerPoint 未正确读取 CLI 插入的音频'
    }
    foreach ($i in 3,4) {
        $added = $deck.Slides.Item($i).Shapes.Item(2)
        if ($added.MediaFormat.Length -lt 1900 -or
            [Math]::Abs($added.MediaFormat.Volume - 0.8) -gt 0.001) {
            throw "PowerPoint 未正确读取第 $i 页插入的视频"
        }
    }
    foreach ($extension in 'mp4','wav') {
        $source = if ($extension -eq 'wav') { "replacement.wav" } else { "sample.mp4" }
        $fileHash = (Get-FileHash -LiteralPath (Join-Path $dir $source)).Hash
        $key = "ppt/media/aaw-$($fileHash.ToLowerInvariant()).$extension"
        if ($after[$key] -ne $fileHash) { throw "插入的 $extension 内容不一致" }
    }
    $old = (Get-FileHash -LiteralPath (Join-Path $dir 'sample.wav')).Hash.ToLowerInvariant()
    if ($after.ContainsKey("ppt/media/aaw-$old.wav")) { throw '已无引用的旧音频仍在文件中' }
    "$edited 已通过 PowerPoint 重开，插入与替换后的媒体可读取，两页共享的原媒体与封面保持一致。"
} finally { $deck.Close() }
