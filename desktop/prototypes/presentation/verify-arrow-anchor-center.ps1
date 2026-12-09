param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$FixtureOnly)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir 'arrow-anchor-reference.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
$records = [System.Collections.Generic.List[object]]::new()
$variants = @(
    @{type=33; name='Right arrow'; w=285; h=93; x=34; y=30; lines=@('Launch Friday','Go'); flip=-1; wrap=-1; align=@(1,1)},
    @{type=34; name='Left arrow H'; w=285; h=93; x=34; y=169; lines=@('Launch Friday','Go'); flip=0; wrap=-1; align=@(3,3)},
    @{type=37; name='Double arrow V'; w=285; h=93; x=34; y=307; lines=@('Confirm','Launch Friday'); flip=1; wrap=-1; align=@(3,2)},
    @{type=53; name='Callout arrow'; w=255; h=122; x=430; y=25; lines=@('Schedule and confirm the shipping window for Friday','Ready'); flip=-1; wrap=-1; align=@(1,1)},
    @{type=35; name='Up arrow'; w=144; h=195; x=485; y=245; lines=@('Schedule','Go'); flip=-1; wrap=0; align=@(1,3)},
    @{type=52; name='Chevron'; w=205; h=93; x=732; y=302; lines=@('Launch Friday','Go'); flip=-1; wrap=-1; align=@(1,3)}
)
try {
    $deck.PageSetup.SlideWidth=960
    $deck.PageSetup.SlideHeight=540
    foreach($center in @(0,1)) {
        $slide=$deck.Slides.Add($center+1,12)
        $slide.FollowMasterBackground=0
        $slide.Background.Fill.ForeColor.RGB=0xFFFFFF
        foreach($spec in $variants) {
            $shape=$slide.Shapes.AddShape($spec.type,$spec.x,$spec.y,$spec.w,$spec.h)
            $shape.Name=$spec.name
            $shape.Fill.ForeColor.RGB=0xE1C999
            $shape.Line.Visible=0
            if ($spec.type -in @(33,34,35,37)) {
                $shape.Adjustments.Item(1)=0.74
                $shape.Adjustments.Item(2)=0.37
            }
            if ($spec.flip -ne -1) { $shape.Flip($spec.flip) }
            $frame=$shape.TextFrame2
            $frame.AutoSize=0
            $frame.WordWrap=$spec.wrap
            $frame.MarginLeft=7
            $frame.MarginRight=25
            $frame.MarginTop=3
            $frame.MarginBottom=4
            $frame.VerticalAnchor=3
            $frame.HorizontalAnchor=1+$center
            $text=$frame.TextRange
            $text.Text=[string]::Join([string][char]13,$spec.lines)
            $text.Font.Name='Arial'
            $text.Font.Size=13
            $text.Font.Fill.ForeColor.RGB=0x161616
            $para=@()
            for($i=1;$i -le $spec.align.Count;$i++) {
                $p=$text.Paragraphs($i,1)
                $p.ParagraphFormat.Alignment=$spec.align[$i-1]
            }
            for($i=1;$i -le $spec.align.Count;$i++) {
                $p=$text.Paragraphs($i,1)
                $para+=@{text=$p.Text; x=$p.BoundLeft; y=$p.BoundTop; w=$p.BoundWidth; h=$p.BoundHeight; align=$p.ParagraphFormat.Alignment}
            }
            $records.Add(@{slide=$center+1; name=$spec.name; anchor=$frame.HorizontalAnchor; paragraphs=$para; box=@($text.BoundLeft,$text.BoundTop,$text.BoundWidth,$text.BoundHeight)})
        }
        $slide.Export((Join-Path $dir "anchor-reference-$($center+1).png"),'PNG',1280,720)
    }
    $deck.SaveAs($sample,24)
    $records | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath (Join-Path $dir 'anchor-bounds.json') -Encoding utf8
} finally { $deck.Close() }

if ($FixtureOnly) { return }

$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge arrow-anchor-center
if ($LASTEXITCODE) { throw '箭头文字块水平居中验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被改写' }
$result = $report | ConvertFrom-Json
$edited = Join-Path $result.work (Split-Path -Leaf $sample)
$deck = $app.Presentations.Open($edited, -1, 0, 0)
try {
    $enabled = $deck.Slides.Item(1).Shapes.Item(1).TextFrame2
    $disabled = $deck.Slides.Item(2).Shapes.Item(3).TextFrame2
    if ($enabled.HorizontalAnchor -ne 2 -or $disabled.HorizontalAnchor -ne 1 -or
        $enabled.MarginLeft -ne 7 -or $enabled.MarginRight -ne 25 -or
        $disabled.TextRange.Paragraphs(1,1).ParagraphFormat.Alignment -ne 3 -or
        $disabled.TextRange.Paragraphs(2,1).ParagraphFormat.Alignment -ne 2) {
        throw '保存后文字块水平居中、边距或段落对齐不一致'
    }
    $result | ConvertTo-Json -Depth 7 -Compress
} finally { $deck.Close() }

