param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [switch]$Table,
    [ValidateSet('rotation','scale','mirror','both')][string]$TableTransform = 'rotation'
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
Add-Type -AssemblyName System.Drawing
$image = Join-Path $dir '组合图片.png'
$bitmap = [Drawing.Bitmap]::new(60, 30)
$painter = [Drawing.Graphics]::FromImage($bitmap)
try {
    $painter.Clear([Drawing.Color]::OrangeRed)
    $painter.FillRectangle([Drawing.Brushes]::DarkBlue, 5, 5, 28, 20)
    $bitmap.Save($image, [Drawing.Imaging.ImageFormat]::Png)
} finally { $painter.Dispose(); $bitmap.Dispose() }
$source = Join-Path $dir '已变换的组合.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $samples = if ($Table) { @('table') } else { @('uniform', 'nonuniform', 'mirror') }
    foreach ($sample in $samples) {
        $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
        $triangle = $slide.Shapes.AddShape(7, 95, 100, 80, 60)
        $triangle.Name = '三角形'
        $triangle.Rotation = 15
        $triangle.Line.Weight = 4
        $triangle.Fill.ForeColor.RGB = 0x366321
        $text = $slide.Shapes.AddTextbox(1, 193, 152, 144, 66)
        $text.Name = '原有文字'
        $text.TextFrame.TextRange.Text = 'Text shape'
        $text.TextFrame.TextRange.Font.Size = 18
        $kind = if ($sample -eq 'nonuniform') { 2 } else { 1 }
        $connector = $slide.Shapes.AddConnector($kind, 160, 95, 321, 177)
        $connector.Name = '连线'
        $picture = $slide.Shapes.AddPicture($image, 0, -1, 360, 125, 92, 46)
        $picture.Name = '彩色图片'
        $group = $slide.Shapes.Range(@($triangle.Name, $text.Name, $connector.Name, $picture.Name)).Group()
        $group.LockAspectRatio = 0
        if ($Table) {
            $tableShape = $slide.Shapes.AddTable(2, 2, 195, 263, 160, 80)
            $tableShape.Name = '组合内表格'
            $tableShape.Table.Cell(1, 1).Shape.TextFrame.TextRange.Text = '表格内容'
            $tableShape.Table.Cell(1, 1).Shape.Fill.ForeColor.RGB = 0xFF00FF
            $tableShape.Table.Cell(2, 2).Shape.Fill.ForeColor.RGB = 0xFFFF00
        } else {
            $group.Width = $group.Width * 1.5
            $group.Height = $group.Height * $(if ($sample -eq 'nonuniform') { 0.7 } else { 1.5 })
        }
        $group.Left = 160
        $group.Top = 105
        $group.Rotation = 28
        if ($sample -eq 'mirror') { $group.Flip(0) }
    }
    $deck.SaveAs($source, 24)
    for ($i = 1; !$Table -and $i -le $deck.Slides.Count; $i++) {
        $slide = $deck.Slides.Item($i)
        $slide.Shapes.Item(1).Ungroup() | Out-Null
        $slide.Export((Join-Path $dir "reference-$i.png"), 'PNG', 1280, 720)
    }
} finally { $deck.Close() }
if ($Table) {
    # PowerPoint 不允许在界面中创建含表格的组合，导入的组合可原生打开和拆分。
    $archive = [IO.Compression.ZipFile]::Open($source, [IO.Compression.ZipArchiveMode]::Update)
    try {
        $entry = $archive.GetEntry('ppt/slides/slide1.xml')
        $reader = [IO.StreamReader]::new($entry.Open())
        try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $frame = $xml.SelectSingleNode("//*[local-name()='graphicFrame']")
        $group = $xml.SelectSingleNode("//*[local-name()='grpSp']")
        [void]$group.AppendChild($frame)
        $transform = $group.SelectSingleNode("./*[local-name()='grpSpPr']/*[local-name()='xfrm']")
        if ($TableTransform -in @('scale','both')) {
            $ext = $transform.SelectSingleNode("./*[local-name()='ext']")
            $ext.SetAttribute('cx', [string][long]([long]$ext.cx * 1.3))
            $ext.SetAttribute('cy', [string][long]([long]$ext.cy * 0.8))
        }
        if ($TableTransform -in @('mirror','both')) {
            $transform.SetAttribute('flipV', '1')
            $tableFrame = $frame.SelectSingleNode("./*[local-name()='xfrm']")
            $tableFrame.SetAttribute('rot', '900000')
        }
        if ($TableTransform -eq 'both') {
            $transform.SetAttribute('flipH', '1')
        }
        $entry.Delete()
        $writer = [IO.StreamWriter]::new($archive.CreateEntry('ppt/slides/slide1.xml').Open())
        try { $xml.Save($writer) } finally { $writer.Dispose() }
    } finally { $archive.Dispose() }
    $deck = $app.Presentations.Open($source, -1, 0, 0)
    try {
        $slide = $deck.Slides.Item(1)
        $slide.Shapes.Item(1).Ungroup() | Out-Null
        $reference = $slide.Shapes.Item('组合内表格')
        $bounds = @($reference.Left, $reference.Top, $reference.Width, $reference.Height, $reference.Rotation)
        $slide.Export((Join-Path $dir 'reference-1.png'), 'PNG', 1280, 720)
        $nativeDeck = Join-Path $dir 'PowerPoint 原生取消组合.pptx'
        $deck.SaveCopyAs($nativeDeck, 24)
    } finally { $deck.Close() }
}
$hash = (Get-FileHash -LiteralPath $source).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$mode = if ($Table) { 'ungroup-rotated-table' } else { 'ungroup-transformed' }
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
if ($LASTEXITCODE) { throw 'PPTX 取消组合验收失败' }
$result = $report | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '样本原件发生变化' }
function Read-TableTransform([string]$path) {
    $archive = [IO.Compression.ZipFile]::OpenRead($path)
    try {
        $reader = [IO.StreamReader]::new($archive.GetEntry('ppt/slides/slide1.xml').Open())
        try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $frame = $xml.SelectSingleNode("//*[local-name()='graphicFrame']/*[local-name()='xfrm']")
        $offset = $frame.SelectSingleNode("./*[local-name()='off']")
        $extent = $frame.SelectSingleNode("./*[local-name()='ext']")
        @([long]$offset.x, [long]$offset.y, [long]$extent.cx, [long]$extent.cy,
          [long]$frame.rot, [int]($frame.flipH -in @('1','true')), [int]($frame.flipV -in @('1','true')))
    } finally { $archive.Dispose() }
}
if ($Table) {
    $written = Read-TableTransform $result.saved
    $native = Read-TableTransform $nativeDeck
    for ($axis = 0; $axis -lt $native.Count; $axis++) {
        if ([Math]::Abs($written[$axis] - $native[$axis]) -gt $(if ($axis -lt 4) { 2 } else { 0 })) {
            throw "原生表格外框或镜像标记不同：$written / $native"
        }
    }
}
function Get-PixelHash([string]$path) {
    $bitmap = [Drawing.Bitmap]::new($path)
    try {
        $rect = [Drawing.Rectangle]::new(0, 0, $bitmap.Width, $bitmap.Height)
        $bits = $bitmap.LockBits($rect, [Drawing.Imaging.ImageLockMode]::ReadOnly, [Drawing.Imaging.PixelFormat]::Format32bppArgb)
        try {
            $bytes = [byte[]]::new([Math]::Abs($bits.Stride) * $bits.Height)
            [Runtime.InteropServices.Marshal]::Copy($bits.Scan0, $bytes, 0, $bytes.Length)
            [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
        } finally { $bitmap.UnlockBits($bits) }
    } finally { $bitmap.Dispose() }
}
$opened = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    for ($i = 1; $i -le $opened.Slides.Count; $i++) {
        $slide = $opened.Slides.Item($i)
        $expectedCount = if ($Table) { 5 } else { 4 }
        if ($slide.Shapes.Count -ne $expectedCount -or $slide.Shapes.Item('原有文字').TextFrame.TextRange.Font.Size -ne 18 -or
            $slide.Shapes.Item('三角形').Line.Weight -ne 4) {
            throw "第 $i 页的对象、字号或线宽被改变"
        }
        if ($Table) {
            $t = $slide.Shapes.Item('组合内表格')
            $geometry = @($t.Left, $t.Top, $t.Width, $t.Height, $t.Rotation)
            for ($axis = 0; $axis -lt $bounds.Count; $axis++) {
                if ([Math]::Abs($geometry[$axis] - $bounds[$axis]) -gt 0.02) {
                    throw "表格第 $axis 项坐标与原生取消组合不同：$geometry / $bounds"
                }
            }
            if ($t.Table.Cell(1, 1).Shape.TextFrame.TextRange.Text -ne '表格内容') {
                throw '表格内容被改动'
            }
        }
        $actual = Join-Path $dir "actual-$i.png"
        $slide.Export($actual, 'PNG', 1280, 720)
        if ((Get-PixelHash $actual) -ne (Get-PixelHash (Join-Path $dir "reference-$i.png"))) {
            throw "第 $i 页与 PowerPoint 原生取消组合的像素不一致"
        }
    }
} finally { $opened.Close() }
$report
