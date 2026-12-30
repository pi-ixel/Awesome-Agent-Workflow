param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$image = Join-Path $directory 'source.png'
$sample = Join-Path $directory 'transparent-color.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'

Add-Type -AssemblyName System.Drawing
$bitmap = [Drawing.Bitmap]::new(120, 90)
try {
    for ($y = 0; $y -lt $bitmap.Height; $y++) {
        for ($x = 0; $x -lt $bitmap.Width; $x++) {
            $color = if ($x -lt 40) { [Drawing.Color]::Red }
                elseif ($x -lt 80) { [Drawing.Color]::FromArgb(0, 160, 0) }
                else { [Drawing.Color]::FromArgb(128, 255, 0, 0) }
            $bitmap.SetPixel($x, $y, $color)
        }
    }
    $bitmap.Save($image, [Drawing.Imaging.ImageFormat]::Png)
} finally { $bitmap.Dispose() }

$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $slide = $deck.Slides.Add(1, 12)
    $slide.FollowMasterBackground = 0
    $slide.Background.Fill.UserPicture($image)
    $picture = $slide.Shapes.AddPicture($image, 0, -1, 0, 0, 100, 100)
    $picture.PictureFormat.TransparentBackground = -1
    $picture.PictureFormat.TransparencyColor = 255
    $picture.Fill.Visible = 0
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }

$zip = [IO.Compression.ZipFile]::Open($sample, [IO.Compression.ZipArchiveMode]::Update)
try {
    $part = 'ppt/slides/slide1.xml'
    $entry = $zip.GetEntry($part)
    $reader = [IO.StreamReader]::new($entry.Open())
    try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
    $names = [Xml.XmlNamespaceManager]::new($xml.NameTable)
    $names.AddNamespace('a', 'http://schemas.openxmlformats.org/drawingml/2006/main')
    $names.AddNamespace('p', 'http://schemas.openxmlformats.org/presentationml/2006/main')
    $picture = $xml.SelectSingleNode('//p:pic', $names)
    $key = $picture.SelectSingleNode('.//a:clrChange', $names)
    if (!$key) { throw 'PowerPoint 未写入原生透明色' }
    $background = $xml.SelectSingleNode('//p:bg//a:blip', $names)
    [void]$background.PrependChild($key)
    [void]$picture.ParentNode.RemoveChild($picture)
    $entry.Delete()
    $writer = [IO.StreamWriter]::new($zip.CreateEntry($part).Open(), [Text.UTF8Encoding]::new($false))
    try { $xml.Save($writer) } finally { $writer.Dispose() }
} finally { $zip.Dispose() }

$deck = $app.Presentations.Open($sample, -1, 0, 0)
try {
    $height = [int][Math]::Round(1280 * $deck.PageSetup.SlideHeight / $deck.PageSetup.SlideWidth)
    $deck.Slides.Item(1).Export((Join-Path $directory 'reference-1.png'), 'PNG', 1280, $height)
} finally { $deck.Close() }

$sourceHash = (Get-FileHash -LiteralPath $sample).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $directory $edge background-picture-color-key
if ($LASTEXITCODE -ne 0) { throw '图片背景透明色验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $sourceHash) { throw '验收源文件已改变' }
$report
