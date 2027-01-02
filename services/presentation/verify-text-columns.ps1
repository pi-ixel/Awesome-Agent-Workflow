param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir 'TextColumns.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $slide = $deck.Slides.Add(1, 12)
    $shapes = @(
        $slide.Shapes.AddTextbox(1, 35, 45, 410, 128)
        $slide.Shapes.AddTextbox(1, 500, 45, 410, 128)
        $slide.Shapes.AddShape(33, 80, 243, 790, 238)
    )
    foreach ($shape in $shapes) {
        $shape.Fill.ForeColor.RGB = 0xE1C999
        $shape.Line.Visible = 0
        $flow = $shape.TextFrame2
        $flow.AutoSize = 0
        $flow.VerticalAnchor = 1
        $flow.WordWrap = -1
        $flow.MarginLeft = 8
        $flow.MarginRight = 8
        $flow.MarginTop = 4
        $flow.MarginBottom = 4
        $flow.Column.Number = 2
        $flow.Column.Spacing = 18
        $flow.TextRange.Text = (1..12 | ForEach-Object { 'Item {0:00}' -f $_ }) -join [char]13
        $flow.TextRange.Font.Name = 'Arial'
        $flow.TextRange.Font.Size = 14
        $flow.TextRange.Font.Fill.ForeColor.RGB = 0x161616
        $flow.TextRange.ParagraphFormat.Alignment = 1
        $flow.TextRange.ParagraphFormat.LineRuleWithin = 0
        $flow.TextRange.ParagraphFormat.SpaceWithin = 18
    }
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }

$zip = [IO.Compression.ZipFile]::Open($sample, 'Update')
try {
    $entry = $zip.GetEntry('ppt/slides/slide1.xml')
    $reader = [IO.StreamReader]::new($entry.Open())
    try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
    $ns.AddNamespace('a', 'http://schemas.openxmlformats.org/drawingml/2006/main')
    $body = $xml.SelectNodes('//a:bodyPr',$ns).Item(1)
    $body.SetAttribute('rtlCol','1')
    $entry.Delete()
    $stream = $zip.CreateEntry('ppt/slides/slide1.xml').Open()
    try { $xml.Save($stream) } finally { $stream.Dispose() }
} finally { $zip.Dispose() }

function Write-LinePositions($path) {
    $deck = $app.Presentations.Open($path,-1,0,0)
    try {
        $slide = $deck.Slides.Item(1)
        $metrics = foreach ($shape in $slide.Shapes) {
            $text = $shape.TextFrame2.TextRange
            ,@(foreach ($i in 1..12) {
                $line = $text.Paragraphs($i,1)
                @{ x = $line.BoundLeft / 0.75; y = $line.BoundTop / 0.75 }
            })
        }
        ConvertTo-Json -InputObject @($metrics) -Depth 4 -Compress |
            Set-Content -LiteralPath (Join-Path $dir 'text-columns.json') -Encoding utf8NoBOM
    } finally { $deck.Close() }
}

$hash = (Get-FileHash -LiteralPath $sample).Hash
Write-LinePositions $sample
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$script = Join-Path $PSScriptRoot 'verify-ui.cjs'
$before = node $script $sample $dir $edge text-columns
if ($LASTEXITCODE) { throw '文字分栏编辑验证失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '验收原件已更改' }
$saved = ($before | ConvertFrom-Json).saved
Write-LinePositions $saved
$after = node $script $saved $dir $edge text-columns-reopen
if ($LASTEXITCODE) { throw '文字分栏重开对照失败' }
[pscustomobject]@{ Saved = $saved; Original = $before | ConvertFrom-Json; Reopened = $after | ConvertFrom-Json } |
    ConvertTo-Json -Depth 5 -Compress
