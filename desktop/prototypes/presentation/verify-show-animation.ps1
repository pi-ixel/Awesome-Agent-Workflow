param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$Trigger, [switch]$Paragraphs, [switch]$Relative, [switch]$Fly, [switch]$Authoring, [switch]$Exit, [switch]$ZoomFixture, [switch]$ZoomDirectionsFixture, [switch]$GrowShrinkFixture, [switch]$SpinFixture, [switch]$CheckerFixture, [switch]$BandFixture, [switch]$RewindFixture, [switch]$AfterHideFixture, [switch]$AfterDimFixture, [switch]$ObjectColors, [switch]$DirectionPairs, [switch]$TrajectoryPairs, [switch]$TextEmphasis, [switch]$CompositeColor, [switch]$GeometryEmphasis, [switch]$MixedEmphasis)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '对象动画验收.pptx'
if ($AfterDimFixture) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth = 720
        $deck.PageSetup.SlideHeight = 405
        $slide = $deck.Slides.Add(1, 12)
        $shape = $slide.Shapes.AddShape(1, 120, 80, 260, 110)
        $shape.Fill.ForeColor.RGB = 255
        $shape.Line.ForeColor.RGB = 16711680
        $shape.Line.Weight = 7
        $shape.TextFrame.TextRange.Text = 'SAMPLE'
        $text = $slide.Shapes.AddTextbox(1, 120, 218, 265, 55)
        $text.TextFrame.TextRange.Text = 'PLAIN'
        $cue = $slide.Shapes.AddShape(1, 485, 90, 105, 70)
        $cue.Fill.ForeColor.RGB = 65535
        $sequence = $slide.TimeLine.MainSequence
        foreach ($target in @($shape, $text)) {
            $target.TextFrame.TextRange.Font.Color.RGB = 65280
            $target.TextFrame.TextRange.Font.Size = 38
            $triggerKind = if ($target.Id -eq $shape.Id) { 1 } else { 2 }
            $effect = $sequence.AddEffect($target, 10, 0, $triggerKind)
            $effect.Timing.Duration = 0.35
            $null = $sequence.ConvertToAfterEffect($effect, 1, (96 + 120 * 256 + 144 * 65536))
        }
        $null = $sequence.AddEffect($cue, 1, 0, 1)
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $source
    return
}
if ($AfterHideFixture) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        foreach ($mode in 1..3) {
            $slide = $deck.Slides.Add($mode, 12)
            $first = $slide.Shapes.AddShape(1, 120, 80, 320, 100)
            $first.TextFrame.TextRange.Text = "After effect $mode"
            $second = $slide.Shapes.AddShape(1, 120, 210, 320, 100)
            $second.TextFrame.TextRange.Text = 'Next effect'
            $sequence = $slide.TimeLine.MainSequence
            $effect = $sequence.AddEffect($first, 10, 0, 1)
            $effect.Timing.Duration = 0.5
            if ($mode -eq 1) {
                $null = $sequence.ConvertToAfterEffect($effect, $mode, 8421504)
            } else {
                $null = $sequence.ConvertToAfterEffect($effect, $mode)
            }
            $null = $sequence.AddEffect($second, 1, 0, 1)
            if ($sequence.Item(1).EffectInformation.AfterEffect -ne $mode) { throw "PowerPoint 未保留后续效果 $mode" }
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $source
    return
}
if ($RewindFixture) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(-1)
    try {
        $deck.PageSetup.SlideWidth = 960
        $deck.PageSetup.SlideHeight = 540
        $slide = $deck.Slides.Add(1, 12)
        $sequence = $slide.TimeLine.MainSequence
        $presets = @(@{name='Grow';id=59}, @{name='Spin';id=61}, @{name='Path';id=149})
        for ($index = 0; $index -lt $presets.Count; $index++) {
            $preset = $presets[$index]
            foreach ($rewind in @($false, $true)) {
                $shape = $slide.Shapes.AddShape(1, 134 + $index * 240, 110 + [int]$rewind * 230, 100, 65)
                $shape.Name = $preset.name + $(if ($rewind) { ' rewind' } else { ' hold' })
                $shape.TextFrame.TextRange.Text = $shape.Name
                $effect = $sequence.AddEffect($shape, $preset.id, 0, 1)
                $effect.Timing.Duration = 0.6
                if ($preset.id -eq 61) { $effect.Behaviors.Item(1).RotationEffect.By = 90 }
                $effect.Timing.RewindAtEnd = if ($rewind) { -1 } else { 0 }
            }
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $source
    return
}
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
if ($BandFixture) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        $presets = @(
            @{ Id = 9; Directions = @(0) }
            @{ Id = 14; Directions = @(16, 17) }
            @{ Id = 18; Directions = @(6, 7, 8, 9) }
            @{ Id = 13; Directions = @(0) }
            @{ Id = 20; Directions = @(0) }
            @{ Id = 21; Directions = @(0) }
        )
        foreach ($exitEffect in @(0, -1)) {
            foreach ($preset in $presets) {
                foreach ($direction in $preset.Directions) {
                    $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
                    $shape = $slide.Shapes.AddShape(1, 240, 180, 160, 120)
                    $effect = $slide.TimeLine.MainSequence.AddEffect($shape, $preset.Id, 0, 1)
                    $effect.Exit = $exitEffect
                    if ($direction) { $effect.EffectParameters.Direction = $direction }
                    $effect.Timing.Duration = 0.6
                }
            }
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $source
    return
}
if ($CheckerFixture) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth = 960
        $deck.PageSetup.SlideHeight = 540
        foreach ($exitEffect in @(0, -1)) {
            foreach ($direction in @(16, 17)) {
                $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
                $shape = $slide.Shapes.AddShape(1, 320, 180, 320, 180)
                $shape.Fill.ForeColor.RGB = 255
                $shape.Line.Visible = 0
                $effect = $slide.TimeLine.MainSequence.AddEffect($shape, 5, 0, 1)
                $effect.Exit = $exitEffect
                $effect.EffectParameters.Direction = $direction
                $effect.Timing.Duration = 1.5
            }
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $source
    return
}
if ($SpinFixture) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        $slide = $deck.Slides.Add(1, 12)
        $shape = $slide.Shapes.AddShape(1, 240, 180, 140, 100)
        $shape.Rotation = 30
        $sequence = $slide.TimeLine.MainSequence
        $first = $sequence.AddEffect($shape, 61, 0, 1)
        $first.Timing.Duration = 1
        $first.Behaviors.Item(1).RotationEffect.By = -90
        $second = $sequence.AddEffect($shape, 61, 0, 1)
        $second.Timing.Duration = 1
        $second.Timing.AutoReverse = -1
        $second.Behaviors.Item(1).RotationEffect.By = 180
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $source
    return
}
if ($GrowShrinkFixture) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        $slide = $deck.Slides.Add(1, 12)
        $shape = $slide.Shapes.AddShape(1, 240, 180, 140, 100)
        $shape.Rotation = 30
        $sequence = $slide.TimeLine.MainSequence
        $first = $sequence.AddEffect($shape, 59, 0, 1)
        $first.Timing.Duration = 1
        $second = $sequence.AddEffect($shape, 59, 0, 1)
        $second.Timing.Duration = 1
        $second.Timing.AutoReverse = -1
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $source
    return
}
if ($ZoomDirectionsFixture) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth = 960
        $deck.PageSetup.SlideHeight = 540
        foreach ($exiting in 0, -1) {
            $directions = if ($exiting) { 19, 20, 29, 31, 32, 33 } else { 19, 20, 29, 30, 32, 34 }
            foreach ($direction in $directions) {
                $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
                $shape = $slide.Shapes.AddShape(1, 240, 180, 140, 100)
                $effect = $slide.TimeLine.MainSequence.AddEffect($shape, 23, 0, 1)
                $effect.Exit = $exiting
                $effect.EffectParameters.Direction = $direction
                if ($effect.EffectParameters.Direction -ne $direction) { throw 'PowerPoint 未写入预期缩放方向' }
            }
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $source
    return
}
if ($ZoomFixture) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        $slide = $deck.Slides.Add(1, 12)
        $shape = $slide.Shapes.AddShape(1, 240, 210, 140, 100)
        $shape.Rotation = 30
        $timeline = $slide.TimeLine.MainSequence
        $entrance = $timeline.AddEffect($shape, 23, 0, 1)
        $entrance.Timing.Duration = 1
        $departure = $timeline.AddEffect($shape, 23, 0, 1)
        $departure.Exit = -1
        $departure.Timing.Duration = 0.6
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $source
    return
}
if ($Exit) {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        foreach ($effectType in 2, 10, 22) {
            $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
            $shape = $slide.Shapes.AddShape(1, 240, 210, 140, 100)
            $sequence = $slide.TimeLine.MainSequence
            $null = $sequence.AddEffect($shape, 1, 0, 1)
            $effect = $sequence.AddEffect($shape, $effectType, 0, 1)
            $effect.Exit = -1
            if ($effectType -ne 10) { $effect.EffectParameters.Direction = 2 }
            $effect.Timing.TriggerDelayTime = 0.05
            $effect.Timing.Duration = 1.25
            $null = $sequence.AddEffect($shape, 1, 0, 1)
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $hash = (Get-FileHash -LiteralPath $source).Hash
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge show-exit-roundtrip
    if ($LASTEXITCODE) { throw '退场动画往返验收失败' }
    if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件发生变化' }
    $output = $result | ConvertFrom-Json
    $saved = $app.Presentations.Open($output.saved, -1, 0, 0)
    try {
        $replacements = 10, 22, 2
        foreach ($index in 1..3) {
            $slide = $saved.Slides.Item($index)
            $sequence = $slide.TimeLine.MainSequence
            if ($sequence.Count -ne 3) { throw "第 $index 页重开后的动画数量不符" }
            foreach ($number in 1..3) {
                $effect = $sequence.Item($number)
                if ($effect.Shape.Id -ne $slide.Shapes.Item(1).Id -or $effect.Timing.TriggerType -ne 1) {
                    throw "第 $index 页第 $number 个动画的对象或触发不符"
                }
                if ($number -eq 2) {
                    if ($effect.EffectType -ne $replacements[$index-1] -or $effect.Exit -ne -1 -or
                        [Math]::Abs($effect.Timing.Duration - 0.6) -gt 0.001 -or
                        [Math]::Abs($effect.Timing.TriggerDelayTime - 0.05) -gt 0.001) {
                        throw "第 $index 页重开后的退场动画或时间不符"
                    }
                    if ($index -eq 3 -and $effect.EffectParameters.Direction -ne 8) {
                        throw 'PowerPoint 重开后的飞出方向并非右下'
                    }
                } elseif ($effect.EffectType -ne 1 -or $effect.Exit -ne 0) {
                    throw "第 $index 页重开后的出现动画不符"
                }
            }
        }
    } finally { $saved.Close() }
    $result
    return
}
if ($ObjectColors) {
    $asset = Join-Path $dir '动画图片.png'
    [IO.File]::WriteAllBytes($asset, [Convert]::FromBase64String('iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAJklEQVR4nGNUz13EAAMH9dfB2UxwFhogXYLF2Ow2nPPVZQkt7AAAQBQGBwMPLT0AAAAASUVORK5CYII='))
    $app = New-Object -ComObject PowerPoint.Application
    $original = $app.Presentations.Add(0)
    try {
        $slide = $original.Slides.Add(1, 12)
        $straight = $slide.Shapes.AddConnector(1, 40, 55, 210, 105)
        $elbow = $slide.Shapes.AddConnector(2, 270, 50, 480, 170)
        $picture = $slide.Shapes.AddPicture($asset, 0, -1, 80, 220, 160, 90)
        foreach ($shape in $straight, $elbow, $picture) {
            $shape.Line.Visible = -1
            $shape.Line.ForeColor.RGB = 8607272
            $shape.Line.Weight = 5
        }
        $straight.Line.EndArrowheadStyle = 3
        $imageFill = $slide.Shapes.AddShape(1, 360, 220, 160, 90)
        $imageFill.Fill.UserPicture($asset)
        $null = $slide.TimeLine.MainSequence.AddEffect($picture, 60, 0, 1)
        $original.SaveAs($source, 24)
    } finally { $original.Close() }
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge show-object-colors
    if ($LASTEXITCODE) { throw '连接线与图片颜色动画验收失败' }
    $sample = $result | ConvertFrom-Json
    $deck = $app.Presentations.Open($sample.sample, -1, 0, 0)
    try {
        $sequence = $deck.Slides.Item(1).TimeLine.MainSequence
        if ($sequence.Count -ne 6) { throw 'PowerPoint 重开的动画数量不符' }
        for ($index = 1; $index -le 6; $index++) {
            $effect = $sequence.Item($index)
            $step = $sample.steps[$index - 1]
            if ($effect.EffectType -ne $step.type -or $effect.Shape.Id -ne $step.target -or
                $effect.Timing.TriggerType -ne 1 -or [Math]::Abs($effect.Timing.Duration - 2) -gt 0.001) {
                throw "PowerPoint 重开的颜色动画不符，序号 $index"
            }
        }
    } finally { $deck.Close() }
    $result
    return
}
if ($TextEmphasis -or $CompositeColor -or $GeometryEmphasis -or $MixedEmphasis) {
    $app = New-Object -ComObject PowerPoint.Application
    $reference = $app.Presentations.Add(0)
    $source = Join-Path $dir '文字强调画布.pptx'
    $native = Join-Path $dir 'PowerPoint 文字强调.pptx'
    $presets = 55, 57, 58, 63, 65, 67, 79
    $kinds = 'changeFont', 'changeFontSize', 'changeFontStyle', 'boldFlash', 'boldReveal', 'underline', 'styleEmphasis'
    if ($CompositeColor) {
        $presets = 66, 68, 69, 70, 71, 72, 73, 74, 76, 78
        $kinds = 'brushOnColor', 'colorBlend', 'colorWave', 'complementaryColor', 'complementaryColor2',
            'contrastingColor', 'darken', 'desaturate', 'flicker', 'lighten'
    } elseif ($GeometryEmphasis) {
        $presets = 75, 80, 82, 52
        $kinds = 'flashBulb', 'teeter', 'wave', 'shimmer'
    } elseif ($MixedEmphasis) {
        $presets = 64, 77, 81
        $kinds = 'blast', 'growWithColor', 'verticalGrow'
    }
    try {
        $slide = $reference.Slides.Add(1, 12)
        $shape = $slide.Shapes.AddShape(1, 80, 80, 200, 100)
        $shape.TextFrame.TextRange.Text = "ABCD"
        if ($CompositeColor -or $MixedEmphasis) {
            $shape.TextFrame.TextRange.Font.Color.RGB = 0x3333aa
            $shape.Fill.ForeColor.RGB = 0x33aa33
            $shape.Line.ForeColor.RGB = 0xaa3333
        }
        $reference.SaveAs($source, 24)
        foreach ($preset in $presets) {
            $null = $slide.TimeLine.MainSequence.AddEffect($shape, $preset, 0, 1)
        }
        $reference.SaveAs($native, 24)
    } finally { $reference.Close() }
    $binary = if ($env:AAW_SLIDES_EXE) { $env:AAW_SLIDES_EXE } else { Join-Path $PSScriptRoot 'target/release/aaw-slides.exe' }
    $inspection = (& $binary inspect $native) | ConvertFrom-Json
    if ($LASTEXITCODE) { throw '读取 PowerPoint 文字强调失败' }
    $effects = @($inspection.deck.slides[0].show_animations | ForEach-Object { $_.effects })
    if (($effects.kind -join ',') -ne ($kinds -join ',')) { throw 'PowerPoint 强调类型不符' }
    if ($CompositeColor) {
        if ($effects[0].compositeColor.letterDelayMs -ne 20 -or -not $effects[2].compositeColor.autoReverse -or
            $effects[3].compositeColor.tracks[0].hslDelta[0] -ne 120 -or
            $effects[4].compositeColor.tracks[0].hslDelta[0] -ne -120 -or
            -not $effects[8].compositeColor.autoReverse -or $effects[8].compositeColor.hold) {
            throw 'PowerPoint 颜色强调的逐字间隔、相对色相或复位时序不符'
        }
    } elseif ($GeometryEmphasis) {
        if ($effects[2].trajectoryLetterDelayMs -ne 50 -or $effects[3].trajectoryLetterDelayMs -ne 50 -or
            $effects[0].trajectory.Count -ne 3 -or $effects[1].trajectory.Count -ne 5) {
            throw 'PowerPoint 几何强调的轨道或逐字间隔不符'
        }
    } elseif ($MixedEmphasis) {
        if ($effects[0].compositeColor.delayMs -ne 100 -or $effects[0].trajectory.Count -ne 6 -or
            $effects[1].textEmphasis.letterDelayMs -ne 50 -or
            -not $effects[2].compositeColor.autoReverse -or $effects[2].compositeColor.timeFilter.Count -ne 3) {
            throw 'PowerPoint 组合强调的轨道、偏移或复位时序不符'
        }
    } elseif ($effects[4].textEmphasis.letterDelayMs -ne 25 -or
        $effects[5].textEmphasis.letterDelayMs -ne 20 -or
        -not $effects[6].textEmphasis.tracks[0].frames[0][1]) {
        throw 'PowerPoint 文字强调逐字间隔或主题颜色不符'
    }
    $mode = if ($CompositeColor) { 'show-composite-color' } elseif ($GeometryEmphasis) { 'show-geometry-emphasis' } elseif ($MixedEmphasis) { 'show-mixed-emphasis' } else { 'show-text-emphasis' }
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
    if ($LASTEXITCODE) { throw '文字强调浏览器回归失败' }
    $sample = $result | ConvertFrom-Json
    $deck = $app.Presentations.Open($sample.sample, -1, 0, 0)
    try {
        $sequence = $deck.Slides.Item(1).TimeLine.MainSequence
        if ($sequence.Count -ne $presets.Count) { throw 'PowerPoint 重开的文字强调数量不符' }
        for ($i = 0; $i -lt $presets.Count; $i++) {
            $effect = $sequence.Item($i + 1)
            if ($effect.EffectType -ne $presets[$i] -or $effect.Timing.TriggerType -ne 1) {
                throw "PowerPoint 重开的文字强调不符，预设 $($presets[$i])"
            }
            $expectedDuration = if ($CompositeColor -and $presets[$i] -in 69, 76) { 2.5 } else { 1.25 }
            if (($CompositeColor -or $GeometryEmphasis -or $MixedEmphasis -or $i -in 1, 3, 5, 6) -and [Math]::Abs($effect.Timing.Duration - $expectedDuration) -gt 0.001) {
                throw "PowerPoint 重开的强调时长不符，预设 $($presets[$i])，实际 $($effect.Timing.Duration)"
            }
        }
    } finally { $deck.Close() }
    $result
    return
}
if ($DirectionPairs -or $TrajectoryPairs) {
    $app = New-Object -ComObject PowerPoint.Application
    $directionSource = Join-Path $dir 'PowerPoint 原生进退场方向.pptx'
    $authoringSource = $source
    $variants = [ordered]@{
        '7' = @(1, 2, 3, 4, 6, 7, 8, 9)
        '12' = @(1, 2, 3, 4)
        '17' = @(1, 2, 3, 4, 16)
        '19' = @(0)
        '41' = @(0)
    }
    if ($TrajectoryPairs) {
        $variants = [ordered]@{}
        foreach ($preset in 28, 29, 34, 37, 40, 50, 31, 33, 44, 45, 48, 49, 53, 36, 38, 43, 46, 47, 25, 35, 51, 32, 11, 15, 24, 27, 30, 26) { $variants["$preset"] = @(0) }
    }
    $reference = $app.Presentations.Add(0)
    try {
        $slide = $reference.Slides.Add(1, 12)
        $shape = $slide.Shapes.AddShape(1, 50, 50, 160, 90)
        if ($TrajectoryPairs) {
            $shape.TextFrame.TextRange.Text = "ABCD"
            $authoringSource = Join-Path $dir '进退场动画画布.pptx'
            $reference.SaveAs($authoringSource, 24)
        }
        foreach ($entry in $variants.GetEnumerator()) {
            $preset = [int]$entry.Key
            $directions = $entry.Value
            foreach ($exitFlag in $(if ($TrajectoryPairs -and ($preset -eq 30 -or $preset -eq 26)) { -1 } else { 0, -1 })) {
                foreach ($direction in $directions) {
                    $native = $slide.TimeLine.MainSequence.AddEffect($shape, $preset, 0, 1)
                    $native.Exit = $exitFlag
                    if ($direction -ne 0) { $native.EffectParameters.Direction = $direction }
                }
            }
        }
        $reference.SaveAs($directionSource, 24)
    } finally { $reference.Close() }
    $binary = if ($env:AAW_SLIDES_EXE) { $env:AAW_SLIDES_EXE } else { Join-Path $PSScriptRoot 'target/release/aaw-slides.exe' }
    $import = (& $binary inspect $directionSource) | ConvertFrom-Json
    $nativeEffects = @($import.deck.slides[0].show_animations | ForEach-Object { $_.effects })
    $counts = $nativeEffects | Group-Object kind -AsHashTable -AsString
    foreach ($phase in 'In', 'Out') {
        if ($TrajectoryPairs) {
            foreach ($kind in 'credits', 'ease', 'rise', 'centerRevolve', 'arc', 'expand',
                'growAndTurn', 'pinwheel', 'spinner', 'stretchy', 'fadedZoom', 'glide', 'fold', 'thinLine', 'whip', 'sling', 'zip', 'arcUp', 'boomerang', 'swing', 'flip', 'lightSpeed', 'flashOnce', 'spiral', 'randomEffect', 'colorReveal') {
                if ($counts["$kind$phase"].Count -ne 1) { throw "PowerPoint 原生动画 $kind$phase 导入不符" }
            }
            continue
        }
        if ($nativeEffects.Count -ne 38 -or $counts["crawl$phase"].Count -ne 8 -or
            $counts["peek$phase"].Count -ne 4 -or $counts["stretch$phase"].Count -ne 5 -or
            $counts["swivel$phase"].Count -ne 1 -or $counts["fadedSwivel$phase"].Count -ne 1) {
            throw "PowerPoint 原生进退场方向导入不符，类型 $phase"
        }
    }
    if ($TrajectoryPairs -and ($counts['floatOut'].Count -ne 1 -or $counts['bounceOut'].Count -ne 1)) {
        throw 'PowerPoint 原生浮出或弹跳退出动画导入不符'
    }
    if ($TrajectoryPairs) {
        foreach ($kind in 'colorRevealIn', 'colorRevealOut') {
            $colors = $counts[$kind][0].colorReveal
            if ($colors.letterInterval -ne 0.5 -or $colors.text.Count -ne 2 -or
                $colors.fill.Count -ne 2 -or $colors.text[0] -eq $colors.text[1]) {
                throw "PowerPoint 颜色显现主题色或逐字时序不符，$kind"
            }
        }
    }
    $mode = if ($TrajectoryPairs) { 'show-trajectory-pairs' } else { 'show-direction-pairs' }
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $authoringSource $dir $edge $mode
    if ($LASTEXITCODE) { throw "进退场画布验收失败，模式 $mode" }
    $sample = $result | ConvertFrom-Json
    $deck = $app.Presentations.Open($sample.sample, -1, 0, 0)
    try {
        $first = $deck.Slides.Item(1).TimeLine.MainSequence
        $expectedCount = if ($TrajectoryPairs) { 54 } else { 38 }
        if ($first.Count -ne $expectedCount) { throw 'PowerPoint 重开的进退场动画数量不符' }
        $index = 1
        foreach ($entry in $variants.GetEnumerator()) {
            $preset = [int]$entry.Key
            $directions = $entry.Value
            foreach ($exitFlag in $(if ($TrajectoryPairs -and ($preset -eq 30 -or $preset -eq 26)) { -1 } else { 0, -1 })) {
                foreach ($direction in $directions) {
                    $effect = $first.Item($index++)
                    if ($effect.EffectType -ne $preset -or $effect.Exit -ne $exitFlag -or
                        ($direction -ne 0 -and $effect.EffectParameters.Direction -ne $direction) -or
                        $effect.Timing.TriggerType -ne 1 -or
                        [Math]::Abs($effect.Timing.Duration - 1.25) -gt 0.001) {
                        throw "PowerPoint 重开的进退场动画不符，序号 $($index - 1)，预设 $preset，方向 $direction，实际 $($effect.EffectType) / $($effect.EffectParameters.Direction)"
                    }
                }
            }
        }
    } finally { $deck.Close() }
    $result
    return
}
if ($Authoring) {
    $app = New-Object -ComObject PowerPoint.Application
    $struct = node (Join-Path $PSScriptRoot 'verify-ui.cjs') (Join-Path $dir '增删动画.pptx') $dir $edge show-animation-structure
    if ($LASTEXITCODE) { throw '增删动画画布验收失败' }
    $structure = $struct | ConvertFrom-Json
    $start = node (Join-Path $PSScriptRoot 'verify-ui.cjs') (Join-Path $dir '编辑动画触发.pptx') $dir $edge show-animation-start
    if ($LASTEXITCODE) { throw '编辑触发画布验收失败' }
    $triggers = $start | ConvertFrom-Json
    $deck = $app.Presentations.Open($structure.sample, -1, 0, 0)
    try {
        $first = $deck.Slides.Item(1).TimeLine.MainSequence
        $second = $deck.Slides.Item(2).TimeLine.MainSequence
        if ($first.Count -ne 75 -or $second.Count -ne 2 -or $second.Item(1).EffectType -ne 1) {
            throw 'PowerPoint 重开后的动画增删或复制不符'
        }
        $presets = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'src/pptx/show_animation/motion_presets.json') -Raw | ConvertFrom-Json
        foreach ($preset in $presets) {
            $motion = $first.Item($preset.id + 1)
            if ($motion.EffectType -ne $preset.officeId -or $motion.Timing.TriggerType -ne 1 -or
                [Math]::Abs($motion.Timing.Duration - 2) -gt 0.001) {
                throw "PowerPoint 重开后的路径 $($preset.id)、触发或时长不符"
            }
        }
        for ($index = 0; $index -lt 4; $index++) {
            $effect = $first.Item(66 + $index)
            $type = @(39, 39, 42, 42)[$index]
            $expectedExit = if ($index % 2) { -1 } else { 0 }
            if ($effect.EffectType -ne $type -or $effect.Exit -ne $expectedExit -or
                $effect.Timing.TriggerType -ne 1 -or [Math]::Abs($effect.Timing.Duration - 1) -gt 0.001) {
                throw "PowerPoint 重开后的垂直淡入淡出动画不符，序号 $index"
            }
        }
        foreach ($entry in @(@(70, 26, 2), @(71, 30, 1))) {
            $native = $first.Item($entry[0])
            if ($native.EffectType -ne $entry[1] -or $native.Timing.TriggerType -ne 1 -or
                [Math]::Abs($native.Timing.Duration - $entry[2]) -gt 0.001) {
                throw "PowerPoint 重开后的复合入场动画不符，序号 $($entry[0])"
            }
        }
        $transparency = $first.Item(72)
        if ($transparency.EffectType -ne 62 -or $transparency.Timing.TriggerType -ne 1) {
            throw 'PowerPoint 重开后的透明度强调动画不符'
        }
        $fontColor = $first.Item(73)
        if ($fontColor.EffectType -ne 56 -or $fontColor.Timing.TriggerType -ne 1 -or
            [Math]::Abs($fontColor.Timing.Duration - 2) -gt 0.001) {
            throw 'PowerPoint 重开后的字体颜色强调动画不符'
        }
        foreach ($entry in @(@(74, 54), @(75, 60))) {
            $paint = $first.Item($entry[0])
            if ($paint.EffectType -ne $entry[1] -or $paint.Timing.TriggerType -ne 1 -or
                [Math]::Abs($paint.Timing.Duration - 2) -gt 0.001) {
                throw "PowerPoint 重开后的形状颜色强调动画不符，序号 $($entry[0])"
            }
        }
        foreach ($effect in $first.Item(1), $second.Item(2)) {
            if ($effect.EffectType -ne 2 -or $effect.Exit -ne -1 -or
                $effect.EffectParameters.Direction -ne 2 -or $effect.Timing.TriggerType -ne 1 -or
                [Math]::Abs($effect.Timing.Duration - 1) -gt 0.001 -or
                [Math]::Abs($effect.Timing.TriggerDelayTime - 0.12) -gt 0.001) {
                throw 'PowerPoint 重开后的飞出方向、触发或时长不符'
            }
        }
    } finally { $deck.Close() }
    foreach ($triggerType in 4, 2) {
        $path = if ($triggerType -eq 4) { $triggers.sample } else { $triggers.automaticSample }
        $deck = $app.Presentations.Open($path, -1, 0, 0)
        try {
            $timeline = $deck.Slides.Item(1).TimeLine
            if ($triggerType -eq 4) {
                if ($timeline.InteractiveSequences.Count -ne 1 -or $timeline.InteractiveSequences.Item(1).Count -ne 1) {
                    throw 'PowerPoint 未把点击对象分组识别为单个动画'
                }
                $effect = $timeline.InteractiveSequences.Item(1).Item(1)
                if ($effect.Timing.TriggerShape.Id -ne $triggers.trigger) { throw 'PowerPoint 重开后触发对象不符' }
            } else {
                if ($timeline.InteractiveSequences.Count -ne 0 -or $timeline.MainSequence.Count -ne 2) {
                    throw 'PowerPoint 重开后页面打开动画未归入主序列'
                }
                $effect = $timeline.MainSequence.Item(1)
            }
            if ($effect.EffectType -ne 10 -or $effect.Shape.Id -ne $triggers.target -or
                $effect.Timing.TriggerType -ne $triggerType -or
                [Math]::Abs($effect.Timing.Duration - 0.12) -gt 0.001 -or
                [Math]::Abs($effect.Timing.TriggerDelayTime - 0.03) -gt 0.001) {
                throw "PowerPoint 重开后的触发类型、动画或时间不符，预期触发类型 $triggerType"
            }
        } finally { $deck.Close() }
    }
    @{ structure = $structure; triggers = $triggers } | ConvertTo-Json -Depth 4
    return
}
if ($Fly) {
    $app = New-Object -ComObject PowerPoint.Application
    $directions = 1, 2, 3, 4, 6, 7, 8, 9
    $deck = $app.Presentations.Add(0)
    try {
        foreach ($direction in $directions) {
            $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
            $shape = $slide.Shapes.AddShape(1, 240, 210, 140, 100)
            foreach ($exit in 0, -1) {
                $effect = $slide.TimeLine.MainSequence.AddEffect($shape, 2, 0, 1)
                $effect.Exit = $exit
                $effect.EffectParameters.Direction = $direction
                $effect.Timing.Duration = 0.8
            }
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $hash = (Get-FileHash -LiteralPath $source).Hash
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge show-native-fly
    if ($LASTEXITCODE) { throw 'PowerPoint 飞行动画画布验收失败' }
    if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件发生变化' }
    $output = $result | ConvertFrom-Json
    $saved = $app.Presentations.Open($output.saved, -1, 0, 0)
    try {
        foreach ($index in 1..$directions.Count) {
            $sequence = $saved.Slides.Item($index).TimeLine.MainSequence
            if ($sequence.Count -ne 2) { throw "第 $index 页的动画数量不符" }
            foreach ($number in 1..2) {
                $effect = $sequence.Item($number)
                $duration = if ($index -eq 1 -and $number -eq 2) { 1.3 } else { 0.8 }
                if ($effect.EffectType -ne 2 -or $effect.Exit -ne (1 - $number) -or
                    $effect.EffectParameters.Direction -ne $directions[$index-1] -or
                    [Math]::Abs($effect.Timing.Duration - $duration) -gt 0.001) {
                    throw "第 $index 页第 $number 个飞行动画重开后不符"
                }
            }
        }
    } finally { $saved.Close() }
    $result
    return
}
if ($Relative) {
    if (Get-Process -Name POWERPNT -ErrorAction SilentlyContinue) { throw 'PowerPoint 正在运行' }
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge show-animation-relative
    if ($LASTEXITCODE) { throw '相对触发画布验收失败' }
    $output = $result | ConvertFrom-Json
    $app = New-Object -ComObject PowerPoint.Application
    try {
        $saved = $app.Presentations.Open($output.sample, -1, 0, 0)
        try {
            $sequence = $saved.Slides.Item(1).TimeLine.MainSequence
            if ($sequence.Count -ne 3) { throw 'PowerPoint 重开后动画数量不符' }
            $delays = 0.025, 0.01, 0.015
            $durations = 0.4, 0.12, 0.1
            foreach ($i in 1..3) {
                $effect = $sequence.Item($i)
                if ($effect.Shape.Id -ne $output.ids[$i-1] -or $effect.EffectType -ne 10 -or
                    $effect.Timing.TriggerType -ne $i -or
                    [Math]::Abs($effect.Timing.TriggerDelayTime - $delays[$i-1]) -gt 0.001 -or
                    [Math]::Abs($effect.Timing.Duration - $durations[$i-1]) -gt 0.001) {
                    throw "PowerPoint 重开后第 $i 个淡入的对象、触发或时间不符"
                }
            }
        } finally { $saved.Close() }
    } finally { $app.Quit() }
    $result
    return
}
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $slide = $deck.Slides.Add(1, 12)
    $slide.SlideShowTransition.AdvanceOnClick = 0
    $effects = @(
        @{ Text = '点击出现'; Effect = 1; Trigger = 1 },
        @{ Text = '同时淡入'; Effect = 10; Trigger = 2; Delay = 0.25; Duration = 0.7 },
        @{ Text = '随后淡出'; Effect = 10; Trigger = 3; Delay = 0.2; Duration = 0.5; Exit = $true },
        @{ Text = '再次点击出现'; Effect = 1; Trigger = 1 }
    )
    for ($i = 0; $i -lt $effects.Count; $i++) {
        $item = $effects[$i]
        $shape = $slide.Shapes.AddTextbox(1, 60, (80+80*$i), 370, 45)
        $shape.TextFrame.TextRange.Text = $item.Text
        $effect = $slide.TimeLine.MainSequence.AddEffect($shape, $item.Effect, 0, $item.Trigger)
        if ($item.Delay) { $effect.Timing.TriggerDelayTime = $item.Delay }
        if ($item.Duration) { $effect.Timing.Duration = $item.Duration }
        if ($item.Exit) { $effect.Exit = -1 }
    }
    $hide = $slide.TimeLine.MainSequence.AddEffect($slide.Shapes.Item(1), 1, 0, 2)
    $hide.Exit = -1
    $auto = $deck.Slides.Add(2, 12)
    $shape = $auto.Shapes.AddTextbox(1, 60, 80, 370, 45)
    $shape.TextFrame.TextRange.Text = '自动出现'
    $effect = $auto.TimeLine.MainSequence.AddEffect($shape, 1, 0, 2)
    $effect.Timing.TriggerDelayTime = 0.4
    $auto.SlideShowTransition.AdvanceOnTime = -1
    $auto.SlideShowTransition.AdvanceTime = 0.6
    $last = $deck.Slides.Add(3, 12)
    $last.Shapes.AddTextbox(1, 60, 80, 370, 45).TextFrame.TextRange.Text = '自动换页后'
    if ($Trigger) {
        $triggerA = $slide.Shapes.AddShape(1, 430, 65, 150, 42)
        $triggerA.TextFrame.TextRange.Text = '触发甲'
        $triggerB = $slide.Shapes.AddShape(1, 430, 125, 150, 42)
        $triggerB.TextFrame.TextRange.Text = '触发乙'
        $in = $slide.Shapes.AddTextbox(1, 610, 65, 240, 42)
        $in.TextFrame.TextRange.Text = '甲淡入'
        $after = $slide.Shapes.AddTextbox(1, 610, 125, 240, 42)
        $after.TextFrame.TextRange.Text = '甲随后出现'
        $exitShape = $slide.Shapes.AddTextbox(1, 610, 185, 240, 42)
        $exitShape.TextFrame.TextRange.Text = '乙消失'
        $seqA = $slide.TimeLine.InteractiveSequences.Add(1)
        $fade = $seqA.AddTriggerEffect($in, 10, 4, $triggerA, '', 0)
        $fade.Timing.TriggerDelayTime = 0.25
        $fade.Timing.Duration = 0.85
        $null = $seqA.AddEffect($after, 1, 0, 3)
        $seqB = $slide.TimeLine.InteractiveSequences.Add(2)
        $hide = $seqB.AddTriggerEffect($exitShape, 1, 4, $triggerB, '', 0)
        $hide.Exit = -1
    }
    if ($Paragraphs) {
        $list = $deck.Slides.Add(4, 12)
        $body = $list.Shapes.AddShape(1, 100, 100, 500, 270)
        $body.TextFrame.TextRange.Text = "标题`r一级甲`r二级甲`r一级乙"
        $body.TextFrame.TextRange.Paragraphs(3, 1).IndentLevel = 2
        $body.TextFrame.TextRange.ParagraphFormat.Bullet.Visible = -1
        $body.TextFrame.TextRange.Font.Color.RGB = 0xFFFFFF
        $null = $list.TimeLine.MainSequence.AddEffect($body, 10, 2, 1)
        $body.TextFrame.TextRange.ParagraphFormat.Alignment = 1
        $list.Shapes.AddTextbox(1, 100, 410, 350, 45).TextFrame.TextRange.Text = '同页备注'
        $bullet = $list.Shapes.AddTextbox(1, 100, 455, 350, 45)
        $bullet.TextFrame.TextRange.Text = '字符项目符号'
        $bullet.TextFrame.TextRange.ParagraphFormat.Bullet.Type = 1
        $bullet.TextFrame.TextRange.ParagraphFormat.Bullet.Character = 0x2022
        $list.Export((Join-Path $dir 'PowerPoint 段落参考.png'), 'PNG', 960, 540)


    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $source).Hash
$mode = if ($Paragraphs) { 'show-paragraph-animation' } elseif ($Trigger) { 'show-object-trigger' } else { 'show-object-animation' }
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
if ($LASTEXITCODE) { throw '放映对象动画验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件发生变化' }
$output = $result | ConvertFrom-Json
function Read-SlideNodes($path, $slide = 'slide1.xml', $select = "/*[local-name()='sld']/*[local-name()='timing']") {
    $zip = [IO.Compression.ZipFile]::OpenRead($path)
    try {
        $reader = [IO.StreamReader]::new($zip.GetEntry("ppt/slides/$slide").Open())
        try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        ($xml.SelectNodes($select) | ForEach-Object OuterXml) -join "`n"
    } finally { $zip.Dispose() }
}
if ((Read-SlideNodes $source) -cne (Read-SlideNodes $output.saved)) { throw '编辑旁边的正文影响了原生动画时间线' }
if ($Paragraphs -and (Read-SlideNodes $source 'slide4.xml') -cne (Read-SlideNodes $output.saved 'slide4.xml')) {
    throw '逐段动画的原生目标或时间线发生变化'
}
if ($Paragraphs) {
    $listStyle = "//*[local-name()='txBody']/*[local-name()='p']/*[local-name()='pPr']"
    if ((Read-SlideNodes $source 'slide4.xml' $listStyle) -cne (Read-SlideNodes $output.saved 'slide4.xml' $listStyle)) {
        throw '编辑列表文字后，编号或段落缩进的原生属性发生变化'
    }
}
$saved = $app.Presentations.Open($output.saved, -1, 0, 0)
try {
    $first = $saved.Slides.Item(1)
    if ($first.TimeLine.MainSequence.Count -ne 5 -or $first.Shapes.Item(1).TextFrame.TextRange.Text -cne '另存正文') {
        throw 'PowerPoint 未重开保存后的动画或正文'
    }
    if ($Paragraphs) {
        $paraSlide = $saved.Slides.Item(4)
        if ($paraSlide.TimeLine.MainSequence.Count -ne 5 -or
            $paraSlide.Shapes.Item(1).TextFrame.TextRange.Paragraphs(3, 1).Text.Trim() -cne '二级甲更新' -or
            $paraSlide.Shapes.Item(2).TextFrame.TextRange.Text -cne '同页新备注') {
            throw 'PowerPoint 重开后段落动画或新备注不符'
        }
    }
    if ($Trigger -and ($first.TimeLine.InteractiveSequences.Count -ne 2 -or
        $first.TimeLine.InteractiveSequences.Item(1).Count -ne 2 -or
        $first.TimeLine.InteractiveSequences.Item(2).Count -ne 1)) {
        throw 'PowerPoint 重开时对象触发分组发生变化'
    }
} finally { $saved.Close() }
"对象动画顺序与保存重开通过。截图 $($output.screenshot)"
