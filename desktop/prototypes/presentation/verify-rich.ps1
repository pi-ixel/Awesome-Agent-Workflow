param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$Range,[switch]$Flow,[switch]$Anchor,[switch]$Style,[switch]$Typography,[switch]$Outline,[switch]$Highlight,[switch]$InlineStyle,[switch]$CanvasRange)
$ErrorActionPreference='Stop'
if (@($Range, $Flow, $Anchor, $Style, $Typography, $Outline, $Highlight, $InlineStyle, $CanvasRange).Where({ $_.IsPresent }).Count -gt 1) {throw '请选择一种选区验收模式'}
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$extension='pptx'
$sample=Join-Path $dir "交付计划富文本.$extension"
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    $slide=$deck.Slides.Add(1,12)
    $shape=$slide.Shapes.AddTextbox(1,64,92,570,210)
    $text=$shape.TextFrame.TextRange
    $text.Text="初稿方案 Review`r第二段固定"
    $text.Font.Name='Arial'
    $first=$text.Characters(1,4).Font
    $first.Size=28
    $first.Bold=if($InlineStyle){0}else{-1}
    $first.Color.RGB=0x905830
    $second=$text.Characters(5,7).Font
    $second.Size=18
    $second.Italic=-1
    $second.Color.RGB=0x458C23
    $text.Paragraphs(2).Font.Size=22
    if($Anchor -or $Style -or $InlineStyle) {
        $plain=$slide.Shapes.AddTextbox(1,64,300,570,70).TextFrame.TextRange
        $plain.Text='完成文档预览'
        $plain.Font.Size=16
    }
    if($Highlight) {
        $table=$slide.Shapes.AddTable(1,1,64,320,270,40).Table
        $table.Cell(1,1).Shape.TextFrame.TextRange.Text='交付日期'
    }
    $deck.SaveAs($sample,24)
    $height=[int][Math]::Round(960*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
    $slide.Export((Join-Path $dir 'reference-1.png'),'PNG',960,$height)
}finally{$deck.Close()}
$hash=(Get-FileHash -LiteralPath $sample).Hash
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$mode=if($CanvasRange){'rich-canvas-range'}elseif($InlineStyle){'rich-inline-style'}elseif($Flow){'rich-flow'}elseif($Range){'rich-range'}elseif($Anchor){'rich-anchor'}elseif($Style){'rich-style'}elseif($Typography){'rich-typography'}elseif($Outline){'rich-outline'}elseif($Highlight){'rich-highlight'}else{'rich'}
if ($InlineStyle) {
    $stability = Join-Path $dir '原位编辑.pptx'
    $fixture = $app.Presentations.Add(0)
    try {
        $page = $fixture.Slides.Add(1, 12)
        $top = 15
        foreach ($value in @('回归文字', '自动换行的中文内容保持每一行的位置', '混合字号中文')) {
            $width = if ($value.StartsWith('自动')) { 220 } else { 420 }
            $frame = $page.Shapes.AddTextbox(1, 60, $top, $width, 150).TextFrame
            $frame.AutoSize = 0
            $frame.WordWrap = -1
            $frame.VerticalAnchor = 3
            $frame.TextRange.Text = $value
            $frame.TextRange.Font.Size = 22
            $frame.TextRange.ParagraphFormat.Alignment = 2
            if ($value.StartsWith('混合')) { $frame.TextRange.Characters(3, 2).Font.Size = 32 }
            $top += 165
        }
        $fixture.SaveAs($stability, 24)
    } finally { $fixture.Close() }
    node (Join-Path $PSScriptRoot 'verify-desktop-editor.cjs') $stability $edge --inline-stability
    if ($LASTEXITCODE) { throw '单击原位编辑逐帧验收失败' }
}
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge $mode
if($LASTEXITCODE){throw '浏览器与 CLI 富文本验收失败'}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收原件被写入'}
$saved=Join-Path ($result | ConvertFrom-Json).work (Split-Path -Leaf $sample)
$deck=$app.Presentations.Open($saved,-1,0,0)
try {
    $shape=$deck.Slides.Item(1).Shapes.Item(1)
    $text=$shape.TextFrame.TextRange
    if($CanvasRange) {
        if($text.Text -ne "初稿方案 Review`r第二段固定"){throw '画布跨段格式修改了正文'}
        $second=$text.Paragraphs(2).Characters(1,2).Font
        if($text.Characters(1,2).Font.Underline -ne 0 -or
            $text.Characters(3,2).Font.Underline -ne -1 -or
            $text.Characters(6,6).Font.Underline -ne -1 -or
            $text.Characters(6,6).Font.Italic -ne -1 -or
            $second.Underline -ne -1 -or $second.Size -ne 22 -or
            $text.Paragraphs(2).Characters(3,3).Font.Underline -ne 0){throw 'PowerPoint 重开后画布跨段选区的边界或原样式不符'}
        "$saved 已用 PowerPoint 确认画布跨段选区和相邻文字样式。"
        return
    }
    if($InlineStyle) {
        $plain=$deck.Slides.Item(1).Shapes.Item(2).TextFrame.TextRange
        if($text.Text -ne "初稿方案 新版Review`r第二段固定" -or $plain.Text -ne '完成文档预览'){throw '快捷键修改了选区之外的文字'}
        if($text.Characters(1,2).Font.Bold -ne -1 -or $text.Characters(3,2).Font.Bold -ne 0 -or
            $text.Characters(6,2).Font.Italic -ne 0 -or $text.Characters(8,6).Font.Italic -ne -1 -or
            $plain.Characters(3,2).Font.Underline -ne -1 -or $plain.Characters(1,2).Font.Underline -ne 0 -or
            $text.Paragraphs(2).Font.Size -ne 22){throw 'PowerPoint 重开后的局部样式不符'}
        "$saved 已用 PowerPoint 确认画布快捷键的选区样式。"
        return
    }
    if($Highlight) {
        if($text.Text -ne "初稿方案 Review`r第二段固定"){throw '高亮改变了正文'}
        $font=$shape.TextFrame2.TextRange.Paragraphs(1,1)
        $cell=$deck.Slides.Item(1).Shapes.Item(2).Table.Cell(1,1).Shape.TextFrame2.TextRange
        if($font.Characters(1,1).Font.Highlight.RGB -ne 0 -or
            $font.Characters(2,1).Font.Highlight.ObjectThemeColor -ne 5 -or
            $font.Characters(3,2).Font.Highlight.RGB -ne 0x6BC0F6 -or
            $font.Characters(6,6).Font.Highlight.RGB -ne 0 -or
            $cell.Font.Highlight.RGB -ne 0x1EDCBE){throw 'PowerPoint 重开后存在高亮颜色或范围差异'}
        $snapshot=($result | ConvertFrom-Json).screenshot
        $height=[int][Math]::Round(960*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
        $powerpoint=Join-Path (Split-Path $snapshot -Parent) 'PowerPoint 文字高亮.png'
        $deck.Slides.Item(1).Export($powerpoint,'PNG',960,$height)
        [pscustomobject]@{Saved=$saved;Canvas=$snapshot;PowerPoint=$powerpoint} | ConvertTo-Json -Compress
        return
    }
    if($Outline) {
        if($text.Text -ne "初稿方案 Review`r第二段固定"){throw '描边改变了正文'}
        $textRange2=$shape.TextFrame2.TextRange
        $first=$textRange2.Paragraphs(1,1).Characters(1,4).Font.Line
        $second=$textRange2.Paragraphs(2,1).Font.Line
        $adjacent=$textRange2.Paragraphs(1,1).Characters(6,6).Font.Line
        if($first.Visible -ne -1 -or $first.Weight -ne 2 -or $first.ForeColor.ObjectThemeColor -ne 5){throw 'PowerPoint 重开后的主题色描边不符'}
        if($second.Visible -ne -1 -or $second.Weight -ne 1.5 -or $second.ForeColor.RGB -ne 0x1442E0){throw 'PowerPoint 重开后的实色描边不符'}
        if($adjacent.Visible -ne 0){throw '相邻文字意外出现描边'}
        $snapshot=($result | ConvertFrom-Json).screenshot
        $height=[int][Math]::Round(960*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
        $powerpoint=Join-Path (Split-Path $snapshot -Parent) 'PowerPoint 文字描边.png'
        $deck.Slides.Item(1).Export($powerpoint,'PNG',960,$height)
        [pscustomobject]@{Saved=$saved;Canvas=$snapshot;PowerPoint=$powerpoint;Theme=$first.ForeColor.RGB} | ConvertTo-Json -Compress
        return
    }
    if($Typography) {
        if($text.Text -ne "初稿方案 Review`r第二段固定"){throw '进阶排版改变了正文'}
        $font=$shape.TextFrame2.TextRange
        $first=$font.Paragraphs(1,1).Characters(1,4).Font
        $second=$font.Paragraphs(2,1).Font
        $adjacent=$font.Paragraphs(1,1).Characters(6,6).Font
        if([Math]::Abs($first.BaselineOffset - 0.3) -gt 0.00001 -or [Math]::Abs($first.Spacing - 1.25) -gt 0.00001 -or
          $first.Kerning -ne 12 -or $first.Strike -ne 2){throw 'PowerPoint 重开后第一段的基线、间距、字偶距或删除线不符'}
        if([Math]::Abs($second.BaselineOffset + 0.25) -gt 0.00001 -or [Math]::Abs($second.Spacing + 0.45) -gt 0.00001 -or
          $second.Kerning -ne 0 -or $second.Strike -ne 1 -or $first.UnderlineStyle -eq $second.UnderlineStyle){throw 'PowerPoint 重开后第二段的排版不符'}
        if($adjacent.BaselineOffset -ne 0 -or $adjacent.Spacing -ne 0 -or $adjacent.Strike -ne 0){throw '相邻文字的排版发生变化'}
        $snapshot=(($result | ConvertFrom-Json).screenshot)
        $height=[int][Math]::Round(960*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
        $powerpoint=Join-Path (Split-Path $snapshot -Parent) 'PowerPoint 进阶文字排版.png'
        $deck.Slides.Item(1).Export($powerpoint,'PNG',960,$height)
        [pscustomobject]@{Saved=$saved;Canvas=$snapshot;PowerPoint=$powerpoint} | ConvertTo-Json -Compress
        return
    }
    if($Style) {
        if($text.Text -ne "修订方案 Review`r第二段固定"){throw "样式编辑后的正文错误 $($text.Text)"}
        $first=$text.Characters(1,4).Font
        $next=$text.Characters($text.Text.IndexOf('Review')+1,6).Font
        $second=$text.Paragraphs(2).Font
        if($first.Name -ne 'Calibri' -or $first.Size -ne 21.5 -or $first.Color.RGB -ne 0x664C21 -or
            $first.Bold -ne 0 -or $first.Italic -ne -1 -or $first.Underline -ne -1){throw '第一段所选文字区间的样式错误'}
        if($next.Size -ne 18 -or $next.Italic -ne -1 -or $next.Color.RGB -ne 0x458C23){throw '相邻区间的原样式发生变化'}
        if($second.Size -ne 24 -or $second.Bold -ne -1){throw '画布提交的第二段样式不符'}
        $plain=$deck.Slides.Item(1).Shapes.Item(2).TextFrame.TextRange
        if($plain.Text -ne '单段加粗' -or $plain.Font.Bold -ne -1 -or $plain.Font.Size -ne 16){throw '单段样式或待提交文字不符'}
        "$saved 已用 PowerPoint 重开确认两段文字、单段样式和相邻区间。"
        return
    }
    if($Anchor) {
        if($text.Text -ne "初〔锚〕稿方案 Review`r第二段〔正则〕固定"){throw "文字锚点保存结果错误 $($text.Text)"}
        $first=$text.Characters(2,3).Font
        $second=$text.Characters($text.Text.IndexOf('〔正则〕')+1,4).Font
        $tail=$text.Characters($text.Text.IndexOf('Review')+1,6).Font
        if($first.Size -ne 28 -or $first.Bold -ne -1 -or $first.Color.RGB -ne 0x905830){throw '插入文字没有继承粗体、字色和字号'}
        if($second.Size -ne 22 -or $tail.Size -ne 18 -or $tail.Italic -ne -1 -or $tail.Color.RGB -ne 0x458C23){throw '保留内容或正则插入的样式不符'}
        $plain=$deck.Slides.Item(1).Shapes.Item(2).TextFrame.TextRange
        if($plain.Text -ne '完成〔单段〕文档预览' -or $plain.Font.Size -ne 16){throw '单段文本锚点内容或样式不符'}
        "$saved 已用 PowerPoint 重开确认文字及样式。"
        return
    }
    if($Flow) {
        if($text.Text -ne "初稿项目`r进展✅段固定"){throw "跨段落替换内容错误 $($text.Text)"}
        if($text.Paragraphs().Count -ne 2 -or $text.Lines().Count -ne 2){throw '新增换行没有生成真正的段落'}
        $head=$text.Paragraphs(1).Characters(1,4).Font
        $cn=$text.Paragraphs(2).Characters(1,3).Font
        $tail=$text.Characters($text.Text.IndexOf('段固定')+1,3).Font
        foreach($font in $head,$cn){
            if($font.Size -ne 28 -or $font.Bold -ne -1 -or $font.Color.RGB -ne 0x905830){throw '新文字未继承选区起点样式'}
        }
        if($tail.Size -ne 22 -or $tail.Bold -ne 0){throw '保留文字的字号或粗体发生变化'}
        "$saved 已用 PowerPoint 确认跨段替换、真正段落和两段样式。"
        return
    }
    if($Range) {
        $break=[char]10
        if($text.Text -ne "初稿项目${break}进展✅iew`r第二段固定"){throw "跨区间替换内容错误 $($text.Text)"}
        if($text.Paragraphs().Count -ne 2 -or $text.Lines().Count -ne 3){throw '新增换行的视觉行数或原段落数不正确'}
        $cn=$text.Characters(1,$text.Text.IndexOf('iew')).Font
        $en=$text.Characters($text.Text.IndexOf('iew')+1,3).Font
    } else {
        if($text.Text -ne "新版交付计划 Quarterly review ✅`r第二段固定"){throw "内容错误 $($text.Text)"}
        $cn=$text.Characters(1,6).Font
        $en=$text.Characters(7,18).Font
    }
    if($cn.Size -ne 28 -or $cn.Bold -ne -1 -or $cn.Color.RGB -ne 0x905830){throw '第一段中文样式不一致'}
    if($en.Size -ne 18 -or $en.Italic -ne -1 -or $en.Color.RGB -ne 0x458C23){throw '英文样式不一致'}
    if($text.Paragraphs(2).Font.Size -ne 22){throw '未修改段落的字体变化'}
    "$saved 已用 PowerPoint 确认两段文字、粗体、斜体、字色和字号。"
} finally {$deck.Close()}
