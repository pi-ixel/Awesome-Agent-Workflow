param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$Sizes, [switch]$Edit, [switch]$Image, [switch]$Table, [switch]$Choice, [switch]$Indent, [double]$LineSpacing, [switch]$Spacing, [switch]$Align)
$ErrorActionPreference = 'Stop'
if ($Spacing) { $Indent = $true }
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '图片项目符号.pptx'
$icon = Join-Path $dir 'bullet.png'
Add-Type -AssemblyName System.Drawing
$bitmap = [Drawing.Bitmap]::new(24, 16)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
try {
    $graphics.FillEllipse([Drawing.Brushes]::DarkOrange, 0, 0, 24, 16)
    $bitmap.Save($icon, [Drawing.Imaging.ImageFormat]::Png)
} finally {
    $graphics.Dispose()
    $bitmap.Dispose()
}
if ($Image -or $Table) {
    $replacement = Join-Path $dir 'replacement.png'
    $bitmap = [Drawing.Bitmap]::new(20, 20)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.FillRectangle([Drawing.Brushes]::RoyalBlue, 1, 1, 18, 18)
        $bitmap.Save($replacement, [Drawing.Imaging.ImageFormat]::Png)
    } finally {
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $slide = $deck.Slides.Add(1, 12)
    $shape = $slide.Shapes.AddTextbox(1, 60, 40, 340, 150)
    $top = if ($Indent -or $Align) { 'Delivery notes and completed milestones continue across several lines in this paragraph.' } else { '第一项' }
    $shape.TextFrame.TextRange.Text = "$top$([char]13)第二项$([char]13)第三项"
    $shape.TextFrame.TextRange.Font.Size = 24
    if ($LineSpacing -gt 0) {
        $spacing = $shape.TextFrame.TextRange.Paragraphs(1, 1).ParagraphFormat
        $spacing.LineRuleWithin = 0
        $spacing.SpaceWithin = $LineSpacing
    }
    $bullet = $shape.TextFrame.TextRange.ParagraphFormat.Bullet
    $bullet.Type = 3
    $bullet.Picture($icon)
    if ($Image -or $Choice) {
        $plain = $slide.Shapes.AddTextbox(1, 460, 40, 260, 100)
        $plain.TextFrame.TextRange.Text = '插入图片符号'
    }
    if ($Table -or $Align) {
        $grid = $slide.Shapes.AddTable(2, 2, 480, 100, 360, 150).Table
        $grid.Cell(1, 1).Shape.TextFrame.TextRange.Text = '待移动单元格'
        $grid.Cell(2, 2).Shape.TextFrame.TextRange.Text = '相邻单元格'
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }

if ($Sizes -or $Edit) {
    # PowerPoint's object model only writes relative bullet sizes; use native XML for fixed points.
    $zip = [IO.Compression.ZipFile]::Open($source, [IO.Compression.ZipArchiveMode]::Update)
    try {
        $part = 'ppt/slides/slide1.xml'
        $original = $zip.GetEntry($part)
        $reader = [IO.StreamReader]::new($original.Open())
        try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
        $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
        $ns.AddNamespace('a', $drawing)
        $markers = @($xml.SelectNodes('//a:pPr/a:buBlip', $ns))
        $tags = @('buSzTx', 'buSzPct', 'buSzPts')
        $values = @('', '150000', '1000')
        if ($markers.Count -ne $tags.Count) { throw '项目符号字号样本不完整' }
        for ($index = 0; $index -lt $markers.Count; $index++) {
            $size = $xml.CreateElement('a', $tags[$index], $drawing)
            if ($values[$index]) { $size.SetAttribute('val', $values[$index]) }
            $paragraph = $markers[$index].ParentNode
            [void]$paragraph.InsertBefore($size, $markers[$index])
        }
        $markers[1].ParentNode.SetAttribute('marL', '457200')
        $markers[1].ParentNode.SetAttribute('indent', '-228600')
        $original.Delete()
        $replacement = $zip.CreateEntry($part)
        $writer = [IO.StreamWriter]::new($replacement.Open())
        try { $writer.Write($xml.OuterXml) } finally { $writer.Dispose() }
    } finally { $zip.Dispose() }
}
$referencePath = Join-Path $dir 'PowerPoint 图片项目符号.png'
$referenceDeck = $app.Presentations.Open($source, -1, 0, 0)
try {
    $referenceDeck.Slides.Item(1).Export($referencePath, 'PNG', 960, 540)
} finally { $referenceDeck.Close() }

function Read-BulletParts([string]$Pptx, [switch]$VerifyEditedSizes, [switch]$VerifyIndent) {
    $zip = [IO.Compression.ZipFile]::OpenRead($Pptx)
    try {
        $entry = $zip.GetEntry('ppt/slides/slide1.xml')
        $reader = [IO.StreamReader]::new($entry.Open())
        try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
        $ns.AddNamespace('a', 'http://schemas.openxmlformats.org/drawingml/2006/main')
        $paragraphs = @($xml.SelectNodes('//a:pPr[a:buBlip]', $ns))
        if ($VerifyIndent -and ($paragraphs[0].marL -ne '609600' -or $paragraphs[0].indent -ne '-533400')) {
            throw '保存包内段落缩进不符'
        }
        if ($Spacing) {
            if ($VerifyIndent -and ($paragraphs[0].lnSpc.spcPts.val -ne '3200' -or
                $paragraphs[0].spcAft.spcPts.val -ne '600' -or
                $paragraphs[1].spcBef.spcPct.val -ne '120000')) {
                throw '保存包内的行距、段前或段后不符'
            }
            foreach ($paragraph in $paragraphs) {
                foreach ($property in $paragraph.SelectNodes('a:lnSpc|a:spcBef|a:spcAft', $ns)) {
                    [void]$paragraph.RemoveChild($property)
                }
            }
        }
        if ($Indent) {
            $paragraphs[0].RemoveAttribute('marL')
            $paragraphs[0].RemoveAttribute('indent')
        }
        if ($VerifyEditedSizes) {
            $first = $paragraphs[0].SelectSingleNode('a:buSzPct', $ns)
            $second = $paragraphs[1].SelectSingleNode('a:buSzPts', $ns)
            $third = $paragraphs[2].SelectSingleNode('a:buSzPts', $ns)
            if ($first.val -ne '125000' -or $second.val -ne '1800' -or $third.val -ne '1000') {
                throw '保存包内项目符号字号不符'
            }
        }
        if ($Edit) {
            foreach ($paragraph in $paragraphs) {
                $properties = $paragraph.SelectNodes('a:buSzTx|a:buSzPct|a:buSzPts', $ns)
                foreach ($property in $properties) { [void]$paragraph.RemoveChild($property) }
            }
        }
        $bullets = @($paragraphs | ForEach-Object OuterXml)
        if ($bullets.Count -ne 3) { throw "图片项目符号数量不符 $($bullets.Count)" }
        $media = @($zip.Entries | Where-Object FullName -Like 'ppt/media/*' | ForEach-Object {
            $stream = $_.Open()
            try { (Get-FileHash -InputStream $stream).Hash } finally { $stream.Dispose() }
        })
        if ($media.Count -eq 0) { throw '文稿缺少内嵌图片' }
        return ($bullets + $media -join [Environment]::NewLine)
    } finally { $zip.Dispose() }
}

function Get-MarkerBounds([string]$Path) {
    $image = [Drawing.Bitmap]::new($Path)
    try {
        $markers = [Collections.Generic.List[object]]::new()
        $marker = $null
        for ($y = 0; $y -lt $image.Height; $y++) {
            $left = $image.Width
            $right = -1
            for ($x = 0; $x -lt $image.Width; $x++) {
                $sample = $image.GetPixel($x, $y)
                if ($sample.R -gt 220 -and $sample.G -gt 85 -and $sample.G -lt 185 -and $sample.B -lt 40) {
                    $left = [Math]::Min($left, $x)
                    $right = $x
                }
            }
            if ($right -eq -1) { $marker = $null; continue }
            if ($null -eq $marker) {
                $marker = [pscustomobject]@{ Left = $left; Right = $right; Height = 0 }
                $markers.Add($marker)
            }
            $marker.Left = [Math]::Min($marker.Left, $left)
            $marker.Right = [Math]::Max($marker.Right, $right)
            $marker.Height++
        }
        $factor = 960 / $image.Width
        return $markers | ForEach-Object {
            [pscustomobject]@{
                Left = $_.Left * $factor
                Width = ($_.Right - $_.Left + 1) * $factor
                Height = $_.Height * $factor
            }
        }
    } finally { $image.Dispose() }
}

$hash = (Get-FileHash -LiteralPath $source).Hash
$mode = if ($Align) { 'list-align' } elseif ($Spacing) { 'list-spacing' } elseif ($Indent) { 'list-indent' } elseif ($Choice) { 'list-marker-choice' } elseif ($Table) { 'list-table-image' } elseif ($Image) { 'list-insert-image' } elseif ($Edit) { 'list-edit-bullets' } else { 'list-picture-bullets' }
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
if ($LASTEXITCODE) { throw '原型图片项目符号验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件发生变化' }
$report = $report | ConvertFrom-Json
if ($Align) {
    $saved = $app.Presentations.Open($report.saved, -1, 0, 0)
    try {
        $objects = $saved.Slides.Item(1).Shapes
        $text = $objects.Item(1).TextFrame.TextRange
        $grid = $objects.Item(2).Table
        $cell = $grid.Cell(1, 1).Shape.TextFrame.TextRange
        if ($text.Paragraphs(1, 1).ParagraphFormat.Alignment -ne 4 -or
            $text.Paragraphs(2, 1).ParagraphFormat.Alignment -ne 2 -or
            $text.Paragraphs(3, 1).ParagraphFormat.Alignment -ne 1 -or
            $cell.ParagraphFormat.Alignment -ne 3) {
            throw 'PowerPoint 读回段落对齐不符'
        }
        if ($text.Paragraphs(2, 1).ParagraphFormat.Bullet.Type -ne 3) { throw '图片项目符号丢失' }
        $alignReference = Join-Path $dir 'PowerPoint 段落对齐.png'
        $saved.Slides.Item(1).Export($alignReference, 'PNG', 960, 540)
    } finally { $saved.Close() }
    $native = @(Get-MarkerBounds $alignReference)
    $actual = @(Get-MarkerBounds $report.screenshot)
    if ($native.Count -ne 3 -or $actual.Count -ne 3) { throw '应显示三个图片项目符号' }
    for ($index = 0; $index -lt 3; $index++) {
        if ([Math]::Abs($native[$index].Left - $actual[$index].Left) -gt 3) {
            throw "段落 $($index + 1) 的符号左缘偏差超过 3 像素"
        }
    }
    "段落四种对齐、图片符号、撤销重做、重启恢复和 PowerPoint 重开通过。截图 $($report.screenshot)"
    return
}
if ($Choice) {
    $saved = $app.Presentations.Open($report.saved, -1, 0, 0)
    try {
        $objects = $saved.Slides.Item(1).Shapes
        $main = $objects.Item(1).TextFrame.TextRange
        $numbered = $main.Paragraphs(1, 1).ParagraphFormat.Bullet
        $removed = $main.Paragraphs(2, 1).ParagraphFormat.Bullet
        $picture = $main.Paragraphs(3, 1).ParagraphFormat.Bullet
        $added = $objects.Item(2).TextFrame.TextRange.ParagraphFormat.Bullet
        if ($numbered.Type -ne 2 -or $numbered.Style -ne 7 -or $numbered.StartValue -ne 4) {
            throw 'PowerPoint 读回编号或起始值不符'
        }
        if ($removed.Type -ne 0 -or $picture.Type -ne 3 -or $added.Type -ne 1 -or $added.Character -ne [int][char]'◆') {
            throw 'PowerPoint 读回清除、保留或新增的符号不符'
        }
    } finally { $saved.Close() }
    "列表添加、切换、清除、撤销重做、重启和 PowerPoint 重开通过。截图 $($report.screenshot)"
    return
}
if ($Table) {
    $saved = $app.Presentations.Open($report.saved, -1, 0, 0)
    try {
        $grid = $saved.Slides.Item(1).Shapes.Item(2).Table
        $text = $grid.Cell(2, 1).Shape.TextFrame.TextRange
        if ($grid.Rows.Count -ne 3 -or $text.Text.Trim() -cne '待移动单元格' -or
            $text.ParagraphFormat.Bullet.Type -ne 3 -or
            [Math]::Abs($text.ParagraphFormat.SpaceAfter - 7.5) -gt 0.01 -or
            $grid.Cell(3, 2).Shape.TextFrame.TextRange.Text.Trim() -cne '相邻单元格') {
            throw 'PowerPoint 重开后的表格、正文或图片符号不符'
        }
    } finally { $saved.Close() }
    $zip = [IO.Compression.ZipFile]::OpenRead($report.saved)
    try {
        $hash = (Get-FileHash -LiteralPath $icon).Hash.ToLowerInvariant()
        $entry = $zip.GetEntry("ppt/media/aaw-$hash.png")
        if ($null -eq $entry) { throw '保存包缺少移行后的项目符号图片' }
        $stream = $entry.Open()
        try {
            if ((Get-FileHash -InputStream $stream).Hash.ToLowerInvariant() -ne $hash) { throw '媒体内容变更' }
        } finally { $stream.Dispose() }
    } finally { $zip.Dispose() }
    "表格图片项目符号在插行、撤销重做、重启、保存与 PowerPoint 重开后均通过。截图 $($report.screenshot)"
    return
}
if ($Image) {
    $saved = $app.Presentations.Open($report.saved, -1, 0, 0)
    try {
        $objects = $saved.Slides.Item(1).Shapes
        foreach ($index in 1..2) {
            $bullet = $objects.Item($index).TextFrame.TextRange.Paragraphs(1, 1).ParagraphFormat.Bullet
            if ($bullet.Type -ne 3) { throw 'PowerPoint 重开后缺少图片项目符号' }
        }
        if ($objects.Item(2).TextFrame.TextRange.Text.Trim() -cne '插入图片符号') {
            throw '插入图片项目符号时更改了正文'
        }
    } finally { $saved.Close() }
    $zip = [IO.Compression.ZipFile]::OpenRead($report.saved)
    try {
        $hash = (Get-FileHash -LiteralPath $replacement).Hash.ToLowerInvariant()
        $expected = "ppt/media/aaw-$hash.png"
        $stored = @($zip.Entries | Where-Object FullName -CEQ $expected)
        if ($stored.Count -ne 1) { throw '同一图片应只保存在一个媒体部件' }
        $reader = [IO.StreamReader]::new($zip.GetEntry('ppt/slides/_rels/slide1.xml.rels').Open())
        try { [xml]$rels = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $target = @($rels.Relationships.Relationship | Where-Object Target -CEQ "/$expected")
        if ($target.Count -ne 1) { throw '同页应复用图片关系' }
    } finally { $zip.Dispose() }
    "图片项目符号新增、替换、重启重做、保存和 PowerPoint 重开通过。截图 $($report.screenshot)"
    return
}
if ((Read-BulletParts $source) -cne (Read-BulletParts $report.saved -VerifyEditedSizes:$Edit -VerifyIndent:$Indent)) {
    throw '保存后的图片项目符号或媒体发生变化'
}
$saved = $app.Presentations.Open($report.saved, -1, 0, 0)
try {
    $text = $saved.Slides.Item(1).Shapes.Item(1).TextFrame.TextRange
    if ($Indent) {
        if ($text.Paragraphs(1, 1).Text.Trim() -cne $top) { throw '项目符号缩进修改影响正文' }
        if ($Spacing) {
            $first = $text.Paragraphs(1, 1).ParagraphFormat
            $second = $text.Paragraphs(2, 1).ParagraphFormat
            if ($first.LineRuleWithin -ne 0 -or [Math]::Abs($first.SpaceWithin - 32) -gt 0.01 -or
                [Math]::Abs($first.SpaceAfter - 6) -gt 0.01 -or
                $second.LineRuleBefore -eq 0 -or [Math]::Abs($second.SpaceBefore - 1.2) -gt 0.01) {
                throw 'PowerPoint 读回的行距、段前或段后间距不符'
            }
        }
        $saved.Slides.Item(1).Export($referencePath, 'PNG', 960, 540)
    } elseif ($text.Paragraphs(2, 1).Text.Trim() -cne '修改后') {
        throw 'PowerPoint 未读到已修改的段落'
    }
    if ($Edit) {
        $first = $text.Paragraphs(1, 1).ParagraphFormat.Bullet.RelativeSize
        if ([Math]::Abs($first - 1.25) -gt 0.01) { throw "PowerPoint 读回百分比字号不符：$first" }
        $saved.Slides.Item(1).Export((Join-Path $dir 'PowerPoint 保存后.png'), 'PNG', 960, 540)
    }
    foreach ($index in 1..3) {
        if ($text.Paragraphs($index, 1).ParagraphFormat.Bullet.Type -ne 3) {
            throw "PowerPoint 未读到第 $index 个图片项目符号"
        }
    }
} finally { $saved.Close() }
$reference = @(Get-MarkerBounds $referencePath)
$actual = @(Get-MarkerBounds $report.screenshot)
if ($reference.Count -ne 3 -or $actual.Count -ne 3) { throw '两张截图都应显示三个完整符号' }
for ($index = 0; $index -lt 3; $index++) {
    foreach ($key in @('Left', 'Width', 'Height')) {
        $delta = [Math]::Abs($reference[$index].$key - $actual[$index].$key)
        if ($delta -gt 3) { throw "第 $($index + 1) 个符号 $key 偏差 $delta 像素" }
    }
}
if ($Indent) {
    function Get-TextLines([string]$Path) {
        $image = [Drawing.Bitmap]::new($Path)
        try {
            $scale = $image.Width / 960
            $lines = [Collections.Generic.List[object]]::new()
            $lastInk = -10
            for ($y = [int](40 * $scale); $y -lt [int](164 * $scale); $y++) {
                for ($x = [int](105 * $scale); $x -lt [int](420 * $scale); $x++) {
                    $pixel = $image.GetPixel($x, $y)
                    if ($pixel.R -ge 105 -or $pixel.G -ge 105 -or $pixel.B -ge 105) { continue }
                    if ($y -gt $lastInk + 2) { $lines.Add([pscustomobject]@{ Left = $x; Top = $y }) }
                    else { $lines[-1].Left = [Math]::Min($lines[-1].Left, $x) }
                    $lastInk = $y
                    break
                }
            }
            return $lines | Select-Object -First 4 | ForEach-Object {
                [pscustomobject]@{ Left = $_.Left / $scale; Top = $_.Top / $scale }
            }
        } finally { $image.Dispose() }
    }
    $nativeStarts = @(Get-TextLines $referencePath)
    $actualStarts = @(Get-TextLines $report.screenshot)
    if ($nativeStarts.Count -ne 4 -or $actualStarts.Count -ne 4) { throw '缩进样本应有四条正文行' }
    for ($index = 0; $index -lt 4; $index++) {
        if ([Math]::Abs($nativeStarts[$index].Left - $actualStarts[$index].Left) -gt 3) {
            throw "PowerPoint 正文第 $($index + 1) 行的左缘不一致"
        }
        if ($index -gt 0) {
            $nativeStep = $nativeStarts[$index].Top - $nativeStarts[$index - 1].Top
            $actualStep = $actualStarts[$index].Top - $actualStarts[$index - 1].Top
            if ([Math]::Abs($nativeStep - $actualStep) -gt 2) {
                throw "PowerPoint 正文第 $($index + 1) 行的行距不一致"
            }
        }
    }
}
if ($Edit) {
    $changed = @(Get-MarkerBounds (Join-Path $dir 'PowerPoint 保存后.png'))
    if ($changed.Count -ne 3 -or $changed[0].Width -le $reference[0].Width -or
        $changed[1].Width -ge $reference[1].Width -or $changed[2].Width -ne $reference[2].Width) {
        throw 'PowerPoint 重开后的符号大小没有按编辑变化'
    }
}
"三段图片项目符号通过画布、放映、PowerPoint 尺寸对照及保存重开。截图 $($report.screenshot)"

