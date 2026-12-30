param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '列表编号验收.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
$stylesBySlide = @(
    ,@(@(7, 4), @(17, 9), @(22, 9), @(29, 8), @(18, 10), @(1, 25))
    ,@(@(19, 9), @(20, 9), @(23, 27), @(24, 27), @(25, 21), @(26, 9))
    ,@(@(27, 9), @(30, 41), @(31, 1), @(32, 1), @(33, 9), @(34, 9))
    ,@(@(35, 9), @(36, 15), @(37, 9), @(38, 9), @(39, 9), @(40, 33))
    ,(,@(18, 19))
)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    for ($page = 0; $page -lt $stylesBySlide.Count; $page++) {
        $styles = $stylesBySlide[$page]
        $slide = $deck.Slides.Add($page + 1, 12)
        for ($index = 0; $index -lt $styles.Count; $index++) {
            $shape = $slide.Shapes.AddTextbox(1, (60 + 280 * ($index % 3)), (40 + 140 * [Math]::Floor($index / 3)), 230, 112)
            $shape.TextFrame.TextRange.Text = "甲`r乙`r丙"
            $bullet = $shape.TextFrame.TextRange.ParagraphFormat.Bullet
            $bullet.Type = 2
            $bullet.Style = $styles[$index][0]
            $bullet.StartValue = $styles[$index][1]
            if ($page -eq 0 -and $index -eq 0) { $bullet.RelativeSize = 1.5 }
        }
        $slide.Export((Join-Path $dir "reference-$($page + 1).png"), 'PNG', 960, 540)
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $source).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge list-numbering
if ($LASTEXITCODE) { throw '原型编号验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件发生变化' }
$report = $report | ConvertFrom-Json
$saved = $app.Presentations.Open($report.saved, -1, 0, 0)
try {
    for ($page = 0; $page -lt $stylesBySlide.Count; $page++) {
        $styles = $stylesBySlide[$page]
        for ($index = 0; $index -lt $styles.Count; $index++) {
            $shape = $saved.Slides.Item($page + 1).Shapes.Item($index + 1)
            $bullet = $shape.TextFrame.TextRange.Paragraphs(1, 1).ParagraphFormat.Bullet
            $expectedStyle, $expectedStart = $styles[$index]
            if ($page -eq 0 -and $index -eq 0 -and [Math]::Abs($bullet.RelativeSize - 1.5) -gt 0.01) {
                throw "PowerPoint 未保留编号字号"
            }
            if ($page -eq 2 -and $index -eq 2) {
                $expectedStyle, $expectedStart = 39, 10
            }
            if ($bullet.Style -ne $expectedStyle -or $bullet.StartValue -ne $expectedStart) {
                throw "PowerPoint 读回第 $($page + 1) 页列表 $($index + 1) 的编号样式或起始值不符"
            }
        }
    }
    $edited = $saved.Slides.Item(1).Shapes.Item(2).TextFrame.TextRange.Paragraphs(2, 1).Text.Trim()
    if ($edited -cne '修改后') { throw 'PowerPoint 未读到已修改的段落' }
} finally { $saved.Close() }
"25 组编号、非 1 起始值及保存重开通过。截图 $($report.screenshot)"
