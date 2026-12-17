param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$Edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory -Force).FullName
$file = Join-Path $dir 'selection.pptx'
$app = New-Object -ComObject PowerPoint.Application
$doc = $app.Presentations.Add(0)
try {
    $doc.PageSetup.SlideWidth = 960
    $doc.PageSetup.SlideHeight = 540
    $slide = $doc.Slides.Add(1,12)
    foreach ($i in 0..3) {
        $box = $slide.Shapes.AddShape(1,(60+200*$i),100,(120+5*$i),60)
        $box.Name = "Box$i"
        $box.TextFrame.TextRange.Text = "Alpha$i"
        $box.Line.ForeColor.RGB = 0
        $box.Line.Weight = 2.25
        $box.Line.DashStyle = 4
        $box.Fill.Solid()
        $box.Fill.ForeColor.RGB = 0xFFC000 + $i
    }
    $slide.Shapes.Range([object[]]@('Box2','Box3')).Group().Name = 'Pair'
    $line = $slide.Shapes.AddLine(50,220,200,240)
    $line.Name = "Line"
    $table = $slide.Shapes.AddTable(2,2,60,360,300,80).Table
    $table.Cell(1,1).Shape.TextFrame.TextRange.Text = 'First'
    $table.Cell(2,2).Shape.TextFrame.TextRange.Text = 'Last'
    $empty = $slide.Shapes.AddShape(9,460,225,100,65)
    $empty.Name = 'Borderless'
    $empty.Line.Visible = 0
    $img = Join-Path $dir "picture.png"
    $slide.Shapes.Item("Box1").Export($img,2)
    $slide.Shapes.AddPicture($img,0,-1,660,225,110,60).Name = 'Picture'
    $doc.SaveAs($file,24)
} finally { $doc.Close() }
$json = node "$PSScriptRoot/verify-desktop-editor.cjs" $file $Edge --selection-tools
if ($LASTEXITCODE) { throw 'Selection tools regression' }
$result = $json | ConvertFrom-Json
$doc = $app.Presentations.Open($result.sample,-1,0,0)
try {
    $shapes = $doc.Slides.Item(1).Shapes
    $a = $shapes.Item('Box0')
    $b = $shapes.Item('Box1')
    $pair = $shapes.Item('Pair')
    if ($shapes.Item('Borderless').Line.Visible -ne 0) { throw 'Unexpected new border' }
    if ([Math]::Abs($shapes.Item('Line').Width - 6*72/2.54) -gt 0.01) { throw 'Line width mismatch' }
    foreach ($shape in @($a,$b)) {
        if ([Math]::Abs($shape.Width - 5*72/2.54) -gt 0.01) { throw 'Unexpected shape width' }
    }
    if ($a.TextFrame.VerticalAnchor -ne 1) { throw 'Text alignment mismatch' }
    if ($a.Height -ne 66 -or $b.Rotation -ne 45) { throw 'Scale or rotation mismatch' }
    if ($a.Line.Weight -ne 2.25 -or $a.Line.DashStyle -ne 4 -or $a.Line.ForeColor.RGB -ne 0xCC7A00) {
        throw 'CLI stroke changed line width, dash or RGB'
    }
    if ([Math]::Abs($pair.Width - 351.75) -gt 0.01 -or $pair.Height -ne 60) { throw 'Group transform mismatch' }
    foreach ($i in 1,2) {
        if ($pair.GroupItems.Item($i).Line.ForeColor.RGB -ne 0xC0) { throw 'Group stroke mismatch' }
    }
    $text = $pair.GroupItems.Item(1).TextFrame.TextRange
    if ($text.Text -ne 'Alpha2') { throw 'Group text changed' }
    foreach ($i in 1..6) {
        if ($text.Characters($i,1).Font.Color.RGB -ne 255) { throw 'Text color mismatch' }
    }
} finally { $doc.Close() }
$json
