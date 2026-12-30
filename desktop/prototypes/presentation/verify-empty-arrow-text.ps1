param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir '已有空白箭头.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $page = $deck.Slides.Add(1, 12)
    for ($i = 0; $i -lt 4; $i++) {
        $shape = $page.Shapes.AddShape(33 + $i, 55 + ($i % 2) * 425, 44 + [Math]::Floor($i / 2) * 215, 292, 158)
        $shape.Fill.ForeColor.RGB = 0xE1C999
        $shape.Line.Visible = 0
        if ($i -eq 0) {
            $text = $shape.TextFrame2
            $text.MarginLeft = 12
            $text.MarginRight = 8
            $text.VerticalAnchor = 4
            $text.TextRange.ParagraphFormat.Alignment = 2
            $text.TextRange.Font.Name = 'Arial'
            $text.TextRange.Font.Bold = -1
            $text.TextRange.Font.Size = 22
            $text.TextRange.Font.Fill.ForeColor.RGB = 0x771F62
        }
        if ($i -eq 3) { $shape.TextFrame2.TextRange.Text = '原样保留' }
    }
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$part = 'ppt/slides/slide1.xml'
function Read-Slide($archive) {
    $reader = [IO.StreamReader]::new($archive.GetEntry($part).Open())
    try { [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
}
$zip = [IO.Compression.ZipFile]::Open($sample, 'Update')
try {
    [xml]$slide = Read-Slide $zip
    $shapes = $slide.SelectNodes('//*[local-name()="sp"]')
    $first = $shapes[0].SelectSingleNode('./*[local-name()="txBody"]')
    if (!$first.SelectSingleNode('.//*[local-name()="endParaRPr"]') -or
        $first.SelectSingleNode('.//*[local-name()="t"]')) {
        throw 'PowerPoint 样本缺少未输入文字时的原生样式'
    }
    $untouched = $shapes[3].OuterXml
    $paragraph = $shapes[1].SelectSingleNode('.//*[local-name()="p"]')
    $paragraph.RemoveAll()
    $shapes[2].RemoveChild($shapes[2].SelectSingleNode('./*[local-name()="txBody"]')) | Out-Null
    $zip.GetEntry($part).Delete()
    $writer = [IO.StreamWriter]::new($zip.CreateEntry($part).Open())
    try { $slide.Save($writer) } finally { $writer.Dispose() }
} finally { $zip.Dispose() }

$hash = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge empty-arrow-text
if ($LASTEXITCODE) { throw '空白箭头的编辑验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件被改写' }
$result = $result | ConvertFrom-Json
$edited = Join-Path $result.work (Split-Path -Leaf $sample)
$zip = [IO.Compression.ZipFile]::OpenRead($edited)
try {
    [xml]$slide = Read-Slide $zip
    if ($slide.SelectNodes('//*[local-name()="sp"]')[3].OuterXml -ne $untouched) {
        throw '未编辑的箭头发生变化'
    }
} finally { $zip.Dispose() }

$deck = $app.Presentations.Open($edited, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    $style = $shapes.Item(1).TextFrame2
    if ($style.TextRange.Text -ne "Outline`rReview" -or $style.MarginLeft -ne 12 -or
        $style.MarginRight -ne 8 -or $style.VerticalAnchor -ne 4 -or
        $style.TextRange.ParagraphFormat.Alignment -ne 2 -or $style.TextRange.Font.Name -ne 'Arial' -or
        $style.TextRange.Font.Bold -ne -1 -or $style.TextRange.Font.Size -ne 22 -or
        $style.TextRange.Font.Fill.ForeColor.RGB -ne 0x771F62) {
        throw '原空白箭头的文字或格式未完整写回'
    }
    if ($shapes.Item(2).TextFrame2.TextRange.Text -ne 'Existing paragraph' -or
        $shapes.Item(3).TextFrame2.TextRange.Text -ne 'New text body') {
        throw 'PowerPoint 未读回补入空白段落和文字区的内容'
    }
    "$edited 已验证空白段落、缺少文字区、原有格式和邻接对象。"
} finally { $deck.Close() }
