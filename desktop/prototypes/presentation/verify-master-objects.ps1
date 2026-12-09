param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$Structure, [switch]$TemplatePictures, [switch]$InsertPictures, [switch]$Svg, [switch]$LayerOrder, [switch]$GroupRemoval, [switch]$GroupInsertion, [switch]$GroupEditing, [switch]$ShapePatterns)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$file = Join-Path $dir '母版普通对象.pptx'
Add-Type -AssemblyName System.Drawing
$picture = Join-Path $dir '图标.png'
$oversample = if ($TemplatePictures) { 160 } else { 16 }
$bitmap = [Drawing.Bitmap]::new($oversample, $oversample)
$graphics = [Drawing.Graphics]::FromImage($bitmap)
try {
    $graphics.Clear([Drawing.Color]::FromArgb(233, 164, 46))
    if ($TemplatePictures) {
        $graphics.FillRectangle([Drawing.Brushes]::RoyalBlue, 0, 0, 60, 160)
        $graphics.FillRectangle([Drawing.Brushes]::SeaGreen, 100, 0, 60, 160)
    }
    $bitmap.Save($picture, [Drawing.Imaging.ImageFormat]::Png)
} finally {
    $graphics.Dispose()
    $bitmap.Dispose()
}
$insertAsset = $picture
if ($Svg) {
    if (!$InsertPictures) { throw 'SVG mode requires -InsertPictures' }
    $insertAsset = Join-Path $dir 'icon.svg'
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 80"><path fill="#e9a42e" d="M0 0H120V80H0z"/></svg>' |
        Set-Content -LiteralPath $insertAsset -Encoding utf8NoBOM
}
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 720
    $deck.PageSetup.SlideHeight = 405
    $master = $deck.SlideMaster
    $master.Theme.ThemeColorScheme.Colors(5).RGB = 0x3322AA
    $shape = $master.Shapes.AddShape(1, 40, 40, 200, 140)
    $shape.Name = 'Master badge'
    if ($ShapePatterns) { $shape.Fill.Patterned(7); $shape.Fill.BackColor.RGB = 0x775522 }
    $shape.Fill.ForeColor.ObjectThemeColor = 5
    $shape.Line.Visible = 0
    $masterIcon = $master.Shapes.AddPicture($picture, 0, -1, 520, 80, 60, 45)
    $masterIcon.Name = 'Master icon'
    $masterText = $master.Shapes.AddTextbox(1, 340, 205, 295, 40)
    $masterText.Name = 'Master note'
    $masterText.TextFrame.TextRange.Text = 'MASTER NOTE'
    if ($LayerOrder -or $GroupRemoval) {
        $cover = $master.Shapes.AddShape(1, 40, 40, 100, 100)
        $cover.Name = 'Master cover'
        $cover.Fill.ForeColor.RGB = 0x446688
        $cover.Line.Visible = 0
    }
    if ($GroupRemoval -or $GroupInsertion) {
        $partA = $master.Shapes.AddShape(1, 580, 240, 40, 20)
        $partA.Name = 'Master group first'
        $partB = $master.Shapes.AddShape(1, 640, 240, 40, 20)
        $partB.Name = 'Master group second'
        $group = $master.Shapes.Range(@($partA.Name, $partB.Name)).Group()
        $group.Name = 'Master group to remove'
    }
    foreach ($showMaster in @(-1, 0)) {
        $layout = $master.CustomLayouts.Add($master.CustomLayouts.Count + 1)
        $layout.DisplayMasterShapes = $showMaster
        for ($index = $layout.Shapes.Placeholders.Count; $index -gt 0; $index--) {
            $layout.Shapes.Placeholders.Item($index).Delete()
        }
        $accent = $layout.Shapes.AddShape(1, 110, 90, 180, 120)
        $accent.Name = 'Layout accent'
        if ($ShapePatterns) { $accent.Fill.Patterned(7); $accent.Fill.BackColor.RGB = 0xCCAA66 }
        $accent.Fill.ForeColor.RGB = 0x336622
        $accent.Line.Visible = 0
        $caption = $layout.Shapes.AddTextbox(1, 340, 300, 295, 42)
        $caption.Name = 'Layout caption'
        $text = $caption.TextFrame.TextRange
        $text.Text = 'Draft Ready'
        $text.Font.Name = 'Calibri'
        $text.Font.Size = 20
        $text.Characters(7, 5).Font.Italic = -1
        $text.Characters(7, 5).Font.Color.RGB = 0x163CB0
        $inheritedStyle = $layout.Shapes.AddShape(1, 590, 260, 70, 30)
        $inheritedStyle.Name = 'Inherited shape style'
        if ($LayerOrder -or $GroupRemoval -or $GroupInsertion -or $GroupEditing) {
            $cover = $layout.Shapes.AddShape(1, 110, 90, 90, 90)
            $cover.Name = 'Layout cover'
            $cover.Fill.ForeColor.RGB = 0x5555DD
            $cover.Line.Visible = 0
            $lower = $layout.Shapes.AddShape(1, 365, 90, 90, 75)
            $lower.Name = 'Group lower'
            if ($GroupEditing) { $lower.TextFrame.TextRange.Text = 'Original group note' }
            $lower.Fill.ForeColor.RGB = 0x4477AA
            $lower.Line.Visible = 0
            $upper = $layout.Shapes.AddShape(1, 365, 90, 90, 75)
            $upper.Name = 'Group upper'
            $upper.Fill.ForeColor.RGB = 0xAA6633
            $upper.Line.Visible = 0
            $inner = $layout.Shapes.Range(@($lower.Name, $upper.Name)).Group()
            $inner.Name = 'Inner group'
            $inner.Rotation = 12
            $peer = $layout.Shapes.AddShape(1, 490, 90, 40, 30)
            $peer.Name = 'Group peer'
            $outer = $layout.Shapes.Range(@($inner.Name, $peer.Name)).Group()
            $outer.Name = 'Outer group'
        }
        if ($TemplatePictures) {
            $layoutIcon = $layout.Shapes.AddPicture($picture, 0, -1, 440, 76, 42, 38)
            $layoutIcon.Name = 'Layout icon'
        }
        if ($Structure) {
            $connector = $layout.Shapes.AddConnector(1, 600, 275, 675, 330)
            $connector.Name = 'Template connector'
            $connector.ConnectorFormat.BeginConnect($inheritedStyle, 4)
        }
        foreach ($showGraphics in @(-1, 0)) {
            $page = $deck.Slides.AddSlide($deck.Slides.Count + 1, $layout)
            $page.DisplayMasterShapes = $showGraphics
            if ($InsertPictures -and $page.SlideIndex -eq 2) {
                $page.DisplayMasterShapes = -1
            }
            if ($page.SlideIndex -eq 1) {
                $content = $page.Shapes.AddShape(1, 135, 105, 45, 40)
                $content.Name = 'Slide content'
                $content.Fill.ForeColor.RGB = 0x804080
                $content.Line.Visible = 0
            }
            $page.Export((Join-Path $dir "reference-$($page.SlideIndex).png"), 'PNG', 720, 405)
        }
    }
    $deck.SaveAs($file, 24)
} finally {
    $deck.Close()
}
$hash = (Get-FileHash -LiteralPath $file).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$mode = if ($ShapePatterns) { 'master-shape-patterns' } elseif ($GroupEditing) { 'master-group-editing' } elseif ($GroupInsertion) { 'master-group-insertion' } elseif ($GroupRemoval) { 'master-group-removal' } elseif ($LayerOrder) { 'master-layer-order' } elseif ($InsertPictures) { 'master-picture-insert' } elseif ($TemplatePictures) { 'master-pictures' } elseif ($Structure) { 'master-structure' } else { 'master-objects' }
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dir $edge $mode
if ($LASTEXITCODE) { throw '母版普通对象验收失败' }
if ((Get-FileHash -LiteralPath $file).Hash -ne $hash) { throw '验收原件被写入' }
$verified = $result | ConvertFrom-Json
$saved = Join-Path $verified.work (Split-Path -Leaf $file)

function Read-PartHashes([string]$Path) {
    $archive = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $hashes = @{}
        foreach ($entry in $archive.Entries) {
            $stream = $entry.Open()
            try { $hashes[$entry.FullName] = (Get-FileHash -InputStream $stream).Hash }
            finally { $stream.Dispose() }
        }
        $hashes
    } finally {
        $archive.Dispose()
    }
}
$before = Read-PartHashes $file
$after = Read-PartHashes $saved
$changed = @($before.Keys | Where-Object { $before[$_] -ne $after[$_] } | Sort-Object)
$parts = @($verified.parts)
if ($InsertPictures) {
    $relationships = @($verified.parts | ForEach-Object { $_ -replace '/([^/]+)$', '/_rels/$1.rels' })
    $parts += $relationships
    if ($Svg) { $parts += '[Content_Types].xml' }
    $added = @($after.Keys | Where-Object { !$before.ContainsKey($_) })
    if ($added.Count -ne 1 -or $added[0] -ne $verified.asset -or
        $after[$verified.asset] -ne (Get-FileHash -LiteralPath $insertAsset).Hash) {
        throw '多处插入应共享同一份嵌入图片'
    }
    $archive = [IO.Compression.ZipFile]::OpenRead($saved)
    try {
        foreach ($rel in $relationships) {
            $reader = [IO.StreamReader]::new($archive.GetEntry($rel).Open())
            try { [xml]$links = $reader.ReadToEnd() } finally { $reader.Dispose() }
            if (@($links.Relationships.Relationship | Where-Object Target -eq "/$($verified.asset)").Count -ne 1) {
                throw "目标模板应只添加一条图片关系：$rel"
            }
        }
    } finally {
        $archive.Dispose()
    }
}
if ($GroupInsertion) {
    $parts += $verified.parts[1] -replace '/([^/]+)$', '/_rels/$1.rels'
    $newMedia = @($after.Keys | Where-Object { $_ -like 'ppt/media/*' -and !$before.ContainsKey($_) })
    if ($newMedia.Count -ne 1 -or $after[$newMedia[0]] -ne (Get-FileHash -LiteralPath $picture).Hash) {
        throw '组内新增图片的字节不符'
    }
}
$expectedCount = $before.Count + [int]$InsertPictures.IsPresent + [int]$GroupInsertion.IsPresent
if ($expectedCount -ne $after.Count -or ($changed -join ',') -ne (($parts | Sort-Object) -join ',')) {
    throw "修改了其他部件：$changed"
}
$deck = $app.Presentations.Open($saved, -1, 0, 0)
try {
    $page = $deck.Slides.Item(1)
    if ($ShapePatterns) {
        $master = $page.Design.SlideMaster.Shapes.Item('Master badge').Fill
        $layout = $page.CustomLayout.Shapes.Item('Layout accent').Fill
        $otherLayout = $deck.Slides.Item(3).CustomLayout.Shapes.Item('Layout accent').Fill
        if ($master.Type -ne 2 -or $master.Pattern -ne 7 -or $master.ForeColor.ObjectThemeColor -ne 5 -or
            $master.BackColor.RGB -ne 0x8C7B6A -or
            $layout.Type -ne 2 -or $layout.Pattern -ne 7 -or $layout.ForeColor.RGB -ne 0x3466D2 -or
            $layout.BackColor.RGB -ne 0xCCAA66 -or $otherLayout.ForeColor.RGB -ne 0x336622) {
            throw 'PowerPoint 重开后模板图案、主题绑定或其他版式不符'
        }
        $newMaster = $page.Design.SlideMaster.Shapes.Item("椭圆 $($verified.masterInsert)").Fill
        $newLayout = $page.CustomLayout.Shapes.Item("椭圆 $($verified.layoutInsert)").Fill
        foreach ($inserted in @($newMaster, $newLayout)) {
            if ($inserted.Type -ne 2 -or $inserted.Pattern -ne 7 -or
                $inserted.ForeColor.RGB -ne 0x664422 -or $inserted.BackColor.RGB -ne 0x77BBDD) {
                throw 'PowerPoint 重开后新建模板形状的图案不符'
            }
        }
        $result
        return
    }
    if ($GroupEditing) {
        $items = $page.CustomLayout.Shapes.Item('Outer group').GroupItems
        $member = $items.Item('Group lower')
        if ($member.TextFrame.TextRange.Text -ne '组内文字' -or
            $member.TextFrame.TextRange.Font.Bold -ne -1 -or
            [Math]::Abs($member.Rotation - 12) -gt 0.1 -or
            $page.Shapes.Item('Slide content').Left -ne 135) {
            throw 'PowerPoint 重开的成员样式或组合变换不符'
        }
        $result
        return
    }
    if ($GroupInsertion) {
        $archive = [IO.Compression.ZipFile]::OpenRead($saved)
        try {
            $reader = [IO.StreamReader]::new($archive.GetEntry($parts[0]).Open())
            try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
            $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
            $ns.AddNamespace('p','http://schemas.openxmlformats.org/presentationml/2006/main')
            $ns.AddNamespace('a','http://schemas.openxmlformats.org/drawingml/2006/main')
            $inner = $xml.SelectSingleNode('//p:grpSp[p:nvGrpSpPr/p:cNvPr/@name="Inner group"]', $ns)
            if (!$inner -or !$inner.SelectSingleNode('p:sp/p:txBody/a:p/a:r/a:t[text()="组合说明"]',$ns) -or
                !$inner.SelectSingleNode('p:graphicFrame/a:graphic/a:graphicData/a:tbl',$ns)) {
                throw '新增文字或表格没有保存在旋转的内层组合'
            }
            $masterGroup = $page.Design.SlideMaster.Shapes.Item('Master group to remove').GroupItems
            if ($page.Shapes.Item('Slide content').Left -ne 135 -or
                $page.CustomLayout.Shapes.Item('Outer group').GroupItems.Count -lt 4 -or
                $masterGroup.Count -ne 3 -or $masterGroup.Item(3).Type -ne 13) {
                throw 'PowerPoint 重开后的组合成员或幻灯片内容不符'
            }
        } finally { $archive.Dispose() }
        $result
        return
    }
    if ($GroupRemoval) {
        $items = $page.CustomLayout.Shapes.Item('Outer group').GroupItems
        $names = @(for ($i=1; $i -le $items.Count; $i++) { $items.Item($i).Name })
        $masterShapes = $page.Design.SlideMaster.Shapes
        $masterNames = @(for ($i=1; $i -le $masterShapes.Count; $i++) { $masterShapes.Item($i).Name })
        if ('Group upper' -in $names -or 'Group lower' -notin $names -or
            'Group peer' -notin $names -or $page.Shapes.Item('Slide content').Left -ne 135 -or
            'Master group to remove' -in $masterNames -or 'Master badge' -notin $masterNames) {
            throw '重开的组合成员或幻灯片内容与预期不符'
        }
        $result
        return
    }
    if ($LayerOrder) {
        $masterShapes = $page.Design.SlideMaster.Shapes
        $layoutShapes = $page.CustomLayout.Shapes
        if ($masterShapes.Item('Master badge').ZOrderPosition -le $masterShapes.Item('Master cover').ZOrderPosition -or
            $layoutShapes.Item('Layout accent').ZOrderPosition -le $layoutShapes.Item('Layout cover').ZOrderPosition -or
            $page.Shapes.Item('Slide content').Left -ne 135) {
            throw 'PowerPoint 重开后的模板对象层级不符'
        }
        $items = $layoutShapes.Item('Outer group').GroupItems
        $names = @(for ($i=1; $i -le $items.Count; $i++) { $items.Item($i).Name })
        if (($names -join ',') -ne 'Group peer,Group upper,Group lower' -or
            [Math]::Abs($items.Item(3).Rotation - 12) -gt 0.1) {
            throw 'PowerPoint 重开后的组合层级或旋转不符'
        }
        $archive = [IO.Compression.ZipFile]::OpenRead($saved)
        try {
            $reader = [IO.StreamReader]::new($archive.GetEntry($parts[1]).Open())
            try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
            $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
            $ns.AddNamespace('p','http://schemas.openxmlformats.org/presentationml/2006/main')
            $inner = $xml.SelectSingleNode('//p:grpSp[p:nvGrpSpPr/p:cNvPr/@name="Outer group"]/p:grpSp[p:nvGrpSpPr/p:cNvPr/@name="Inner group"]', $ns)
            $members = if ($inner) { @($inner.SelectNodes('p:sp/p:nvSpPr/p:cNvPr/@name', $ns) | ForEach-Object Value) }
            if (($members -join ',') -ne 'Group upper,Group lower') {
                throw '保存的 PPTX 未保留内外两层组合'
            }
        } finally { $archive.Dispose() }
        $result
        return
    }
    if ($InsertPictures) {
        $first = $page.Design.SlideMaster.Shapes.Item($verified.firstName)
        $second = $page.Design.SlideMaster.Shapes.Item($verified.secondName)
        $third = $page.CustomLayout.Shapes.Item($verified.thirdName)
        $expectedType = if ($Svg) { 28 } else { 13 }
        if ($first.Type -ne $expectedType -or $second.Type -ne $expectedType -or $third.Type -ne $expectedType -or
            $second.Left -ne 350 -or $second.PictureFormat.CropLeft -le 0 -or
            $first.Width -ne $third.Width -or $first.Height -ne $third.Height -or
            $page.Shapes.Item('Slide content').Left -ne 135) {
            throw 'PowerPoint 重开后的模板插图、裁切或页面内容不符'
        }
        [pscustomobject]@{ Saved = $saved; ChangedParts = $changed; Asset = $verified.asset } | ConvertTo-Json -Compress
        return
    }
    if ($TemplatePictures) {
        $icon = $page.Design.SlideMaster.Shapes.Item('Master icon')
        $layoutShapes = $page.CustomLayout.Shapes
        $layoutIcon = $layoutShapes.Item('Layout icon')
        $otherIcon = $deck.Slides.Item(3).CustomLayout.Shapes.Item('Layout icon')
        if ($icon.Type -ne 13 -or $icon.Left -ne 455 -or $icon.Width -ne 76 -or
            $icon.PictureFormat.CropLeft -le 0 -or $icon.PictureFormat.CropTop -le 0 -or
            $icon.PictureFormat.CropRight -le 0 -or $icon.PictureFormat.CropBottom -ne 0 -or
            $layoutIcon.Type -ne 13 -or $layoutIcon.PictureFormat.CropRight -le 0 -or
            $otherIcon.Type -ne 13 -or $otherIcon.Top -ne 76 -or $otherIcon.PictureFormat.CropRight -ne 0 -or
            $page.Shapes.Item('Slide content').Left -ne 135) {
            throw 'PowerPoint 重开后的模板图片位置、尺寸或引用不符'
        }
        $package=[IO.Compression.ZipFile]::OpenRead($saved)
        try {
            foreach ($part in $verified.parts) {
                $reader=[IO.StreamReader]::new($package.GetEntry($part).Open())
                try{[xml]$doc=$reader.ReadToEnd()}finally{$reader.Dispose()}
                $alpha=$doc.SelectSingleNode("//*[local-name()='alphaModFix']")
                $rect=$doc.SelectSingleNode("//*[local-name()='fillRect']")
                $actual=@($alpha.amt,$rect.l,$rect.t,$rect.r,$rect.b) -join ','
                $target=if($part -like 'ppt/slideMasters/*'){'65000,8000,4000,-6000,5000'}else{'40000,5000,0,0,0'}
                if($actual -ne $target){throw "模板图片外观写回不符：$part $actual"}
            }
        } finally {$package.Dispose()}
        $native = Join-Path $verified.work 'PowerPoint 模板图片裁切.png'
        $page.Export($native, 'PNG', 720, 405)
        $expected = [Drawing.Bitmap]::new($native)
        $actual = [Drawing.Bitmap]::new($verified.canvas)
        try {
            foreach ($x in @(438, 445, 451, 469, 489, 499, 514, 534)) {
                $a = $actual.GetPixel([int]($x * $actual.Width / 720), [int](100 * $actual.Height / 405))
                $b = $expected.GetPixel($x, 100)
                $delta = @([Math]::Abs($a.R - $b.R), [Math]::Abs($a.G - $b.G), [Math]::Abs($a.B - $b.B))
                if (($delta | Measure-Object -Maximum).Maximum -gt 6) {
                    throw "图片裁切后采样点 $x,100 不符：$($a.Name) / $($b.Name)"
                }
            }
        } finally {
            $actual.Dispose()
            $expected.Dispose()
        }
        [pscustomobject]@{ Saved = $saved; Canvas = $verified.canvas; PowerPoint = $native; ChangedParts = $changed } | ConvertTo-Json -Compress
        return
    }
    if ($Structure) {
        $masterShapes = $page.Design.SlideMaster.Shapes
        $layoutShapes = $page.CustomLayout.Shapes
        $note = $masterShapes.Item($verified.textName)
        $ellipse = $layoutShapes.Item($verified.shapeName)
        $connector = $layoutShapes.Item('Template connector')
        $line = $masterShapes.Item($verified.lineName)
        $bend = $layoutShapes.Item($verified.bendName)
        # https://learn.microsoft.com/en-us/office/vba/api/Office.MsoArrowheadStyle
        $diamond, $triangle, $oval = 5, 2, 6
        $layoutNames = @(for ($i = 1; $i -le $layoutShapes.Count; $i++) { $layoutShapes.Item($i).Name })
        if ($note.TextFrame.TextRange.Text -ne '季度 <&> 评审' -or $note.TextFrame.TextRange.Font.Size -ne 26 -or
            $ellipse.AutoShapeType -ne 9 -or $ellipse.Fill.ForeColor.RGB -ne 0x526B28 -or
            $ellipse.Left -ne 370 -or 'Layout accent' -in $layoutNames -or
            $layoutShapes.Item($layoutShapes.Count - 1).Name -ne $verified.shapeName -or
            $layoutShapes.Item($layoutShapes.Count).Name -ne $verified.bendName -or
            $line.Connector -ne -1 -or $bend.Connector -ne -1 -or
            $line.ConnectorFormat.Type -ne 1 -or $bend.ConnectorFormat.Type -ne 2 -or
            $line.Left -ne 35 -or $line.Line.Weight -ne 3 -or
            $line.Line.BeginArrowheadStyle -ne $diamond -or
            $line.Line.EndArrowheadStyle -ne $triangle -or
            $bend.Line.EndArrowheadStyle -ne $oval -or
            $bend.ConnectorFormat.BeginConnectedShape.Name -ne 'Inherited shape style' -or
            $connector.ConnectorFormat.BeginConnectedShape.Name -ne 'Inherited shape style' -or
            $connector.ConnectorFormat.BeginConnectedShape.Left -ne 560 -or
            [Math]::Abs($connector.Left - $verified.boundLineLeft) -gt 0.01 -or
            $page.Shapes.Item('Slide content').Left -ne 135) {
            throw 'PowerPoint 重开后的模板增删、样式、层级或引用不符'
        }
        $native = Join-Path $verified.work 'PowerPoint 模板对象增删.png'
        $page.Export($native, 'PNG', 720, 405)
        $expected = [Drawing.Bitmap]::new($native)
        $actual = [Drawing.Bitmap]::new($verified.canvas)
        try {
            foreach ($point in @(@(60,60), @(250,160), @(480,215), @(535,95))) {
                $x, $y = $point
                $a = $actual.GetPixel([int]($x * $actual.Width / 720), [int]($y * $actual.Height / 405))
                $b = $expected.GetPixel($x, $y)
                if ($a.ToArgb() -ne $b.ToArgb()) {
                    throw "模板对象增删后采样点 $x,$y 不符：$($a.Name) / $($b.Name)"
                }
            }
        } finally {
            $actual.Dispose()
            $expected.Dispose()
        }
        [pscustomobject]@{ Saved = $saved; Canvas = $verified.canvas; PowerPoint = $native; ChangedParts = $changed } | ConvertTo-Json -Compress
        return
    }
    $master = $page.Design.SlideMaster.Shapes.Item('Master badge')
    $layout = $page.CustomLayout.Shapes.Item('Layout accent')
    $explicitStyle = $page.CustomLayout.Shapes.Item('Inherited shape style')
    if ([Math]::Abs($master.Left - 320) -gt 0.05 -or [Math]::Abs($master.Width - 230) -gt 0.05 -or
        [Math]::Abs($layout.Top - 245) -gt 0.05 -or $page.Shapes.Item('Slide content').Left -ne 135) {
        throw 'PowerPoint 重开后的普通对象位置或尺寸不符'
    }
    if ($master.Fill.ForeColor.ObjectThemeColor -ne 5 -or [Math]::Abs($master.Fill.Transparency - 0.2) -gt 0.001 -or
        $master.Line.DashStyle -ne 4 -or $master.Line.Weight -ne 3 -or $master.Line.ForeColor.RGB -ne 0x9F4030 -or
        $layout.Fill.Type -ne 3 -or $layout.Fill.GradientStops.Count -ne 2 -or
        $layout.Fill.GradientStops.Item(1).Color.RGB -ne 0x725A20 -or
        $layout.Fill.GradientStops.Item(2).Color.RGB -ne 0xA6CCE0 -or
        $explicitStyle.Fill.ForeColor.RGB -ne 0x4A8452 -or $explicitStyle.Line.ForeColor.RGB -ne 0x332211) {
        throw 'PowerPoint 重开后的填充、主题绑定或描边参数不符'
    }
    $masterText = $page.Design.SlideMaster.Shapes.Item('Master note').TextFrame.TextRange
    $masterFont = $page.Design.SlideMaster.Shapes.Item('Master note').TextFrame2.TextRange.Font
    $caption = $page.CustomLayout.Shapes.Item('Layout caption').TextFrame.TextRange
    $captionText = $page.CustomLayout.Shapes.Item('Layout caption').TextFrame2.TextRange
    $first = $captionText.Characters(1, 8).Font
    $neighbor = $captionText.Characters(10, 5).Font
    if ($masterText.Text -ne 'Master <&> verified' -or $masterText.Font.Size -ne 22 -or
        $caption.Text -ne 'Reviewed Ready' -or
        $caption.Characters(1, 8).Font.Bold -ne -1 -or $caption.Characters(1, 8).Font.Color.RGB -ne 0x725A20 -or
        $caption.Characters(1, 8).Font.Underline -ne -1 -or
        $caption.Characters(10, 5).Font.Italic -ne -1 -or $caption.Characters(10, 5).Font.Color.RGB -ne 0x163CB0) {
        throw 'PowerPoint 重开后的模板文字、样式或相邻文字不符'
    }
    if ([Math]::Abs($masterFont.Spacing + 0.45) -gt 0.001 -or [Math]::Abs($masterFont.BaselineOffset + 0.25) -gt 0.001 -or
        [Math]::Abs($first.Spacing - 1.25) -gt 0.001 -or [Math]::Abs($first.BaselineOffset - 0.3) -gt 0.001 -or
        $first.Kerning -ne 12 -or $neighbor.Spacing -ne 0 -or $neighbor.BaselineOffset -ne 0) {
        throw 'PowerPoint 重开后的模板字符间距、基线或字偶距不符'
    }
    if ($masterFont.Highlight.ObjectThemeColor -ne 5 -or $first.Highlight.RGB -ne 0x68D2F6 -or
        $neighbor.Highlight.RGB -ne 0) {
        throw 'PowerPoint 重开后的模板文字高亮不符'
    }
    if ($first.Line.Visible -ne -1 -or $first.Line.ForeColor.RGB -ne 0xA35614 -or
        $first.Line.Weight -ne 1.5 -or $first.Line.DashStyle -ne 4 -or
        $masterFont.Line.Weight -ne 2 -or $neighbor.Line.Visible -ne 0) {
        throw 'PowerPoint 重开后的模板文字描边不符'
    }
    $native = Join-Path $verified.work 'PowerPoint 普通对象重开.png'
    $page.Export($native, 'PNG', 720, 405)
    $expected = [Drawing.Bitmap]::new($native)
    $actual = [Drawing.Bitmap]::new($verified.canvas)
    $maxColorDelta = 0
    try {
        foreach ($point in @(@(60,60), @(345,63), @(120,258), @(535,95), @(150,125), @(610,274))) {
            $x, $y = $point
            $a = $actual.GetPixel([int]($x * $actual.Width / 720), [int]($y * $actual.Height / 405))
            $b = $expected.GetPixel($x, $y)
            $delta = [Math]::Max([Math]::Abs($a.R-$b.R), [Math]::Max([Math]::Abs($a.G-$b.G),[Math]::Abs($a.B-$b.B)))
            $maxColorDelta = [Math]::Max($maxColorDelta, $delta)
            # 渐变中间色沿用 verify-ui.cjs 的线性渐变采样容差。
            $tolerance = if ($x -eq 120 -and $y -eq 258) { 8 } else { 3 }
            if ($delta -gt $tolerance) {
                throw "编辑后的采样点 $x,$y 不符：$($a.Name) / $($b.Name)，通道差 $delta（容差 $tolerance）"
            }
        }
    } finally {
        $actual.Dispose()
        $expected.Dispose()
    }
} finally {
    $deck.Close()
}
[pscustomobject]@{ Saved = $saved; Canvas = $verified.canvas; PowerPoint = $native; ChangedParts = $changed; MaxColorDelta = $maxColorDelta } | ConvertTo-Json -Compress
