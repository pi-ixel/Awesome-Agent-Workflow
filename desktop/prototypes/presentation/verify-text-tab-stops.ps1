param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$NativeFixture,
    [string]$Cli = $env:AAW_SLIDES_EXE,
    [string]$Edge = (Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe')
)
$ErrorActionPreference = 'Stop'
$root = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $root '段落制表位.pptx'
if ($NativeFixture) {
    Copy-Item -LiteralPath $NativeFixture -Destination $source
} else {
    $app = New-Object -ComObject PowerPoint.Application
    $deck = $app.Presentations.Add(0)
    try {
        $deck.PageSetup.SlideWidth = 720
        $deck.PageSetup.SlideHeight = 405
        $slide = $deck.Slides.Add(1, 12)
        foreach ($index in 0..1) {
            $box = $slide.Shapes.AddTextbox(1, 64, 50 + $index * 95, 600, 63)
            $box.Name = @('明确制表位', '默认制表间距')[$index]
            $frame = $box.TextFrame
            $frame.MarginLeft = 13
            $frame.MarginRight = 9
            $frame.MarginTop = 0
            $frame.WordWrap = -1
            $frame.AutoSize = 0
            $range = $frame.TextRange
            $range.Text = @("A`tLeft`tCenter`tRight`t12.34", "Wide text`tB`tC`tD")[$index]
            $range.Font.Name = 'Arial'
            $range.Font.Size = 22
            $range.Font.Color.RGB = 0
            $range.ParagraphFormat.Alignment = 1
            $tabs = $frame.Ruler.TabStops
            $tabs.DefaultSpacing = 63
            if ($index -eq 0) {
                $stops = @(82, 198, 330, 462)
                foreach ($stop in 1..4) { $null = $tabs.Add($stop, $stops[$stop - 1]) }
            }
        }
        $deck.SaveAs($source, 24)
        $slide.Export((Join-Path $root 'PowerPoint.png'), 'PNG', 1440, 810)
    } finally { $deck.Close() }
}

$initial = (Get-FileHash -LiteralPath $source).Hash
$previous = $env:AAW_SLIDES_EXE
try {
    if ($Cli) { $env:AAW_SLIDES_EXE = $Cli }
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $root $Edge 'text-tab-stops'
    if ($LASTEXITCODE -ne 0) { throw '段落制表位浏览器验收失败' }
} finally { $env:AAW_SLIDES_EXE = $previous }
if ((Get-FileHash -LiteralPath $source).Hash -ne $initial) { throw '验收原件被改写' }
$result = $result | ConvertFrom-Json

Add-Type -AssemblyName System.IO.Compression.FileSystem
function Read-ParagraphProperties([string]$Path) {
    $archive = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $reader = [IO.StreamReader]::new($archive.GetEntry('ppt/slides/slide1.xml').Open())
        try { [xml]$slide = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $slide.SelectNodes('//*[local-name()="pPr" and @defTabSz]') | ForEach-Object OuterXml
    } finally { $archive.Dispose() }
}
if (@(Compare-Object @(Read-ParagraphProperties $source) @(Read-ParagraphProperties $result.saved)).Count) {
    throw '文字编辑改写了原生制表位属性'
}
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    $expected = @("AB`tLeft`tCenter`tRight`t12.34", "Data`tB`tC`tD")
    foreach ($index in 1..2) {
        $frame = $shapes.Item($index).TextFrame
        $tabs = $frame.Ruler.TabStops
        if ($frame.TextRange.Text -ne $expected[$index - 1] -or [Math]::Abs($tabs.DefaultSpacing - 63) -gt 0.01) {
            throw "PowerPoint 第 $index 个文字框的制表间距或文字不符"
        }
        if ($index -eq 1 -and $tabs.Count -ne 4) { throw 'PowerPoint 制表位数量不符' }
        $start = 1
        $words = $frame.TextRange.Text.Split([char]9)
        for ($word = 0; $word -lt $words.Count; $word++) {
            $range = $frame.TextRange.Characters($start, $words[$word].Length)
            if ([Math]::Abs($range.BoundLeft - $result.savedStarts[$index - 1][$word]) -ge 1) {
                throw "第 $index 个文字框的第 $word 个词超出 1 pt 对照门限"
            }
            $start += $words[$word].Length + 1
        }
    }
    $result | ConvertTo-Json -Depth 5 -Compress
} finally { $deck.Close() }
