param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$TemplateAnchor, [switch]$TemplateLayout, [switch]$SlideTextLayout, [switch]$TableTextLayout, [switch]$TemplateOrientation, [switch]$StackedDirections)

$ErrorActionPreference = 'Stop'
$powerpointWasRunning = [bool](Get-Process -Name POWERPNT -ErrorAction SilentlyContinue)
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
try {
    if ($StackedDirections) {
        $source = Join-Path $dir 'stacked-directions.pptx'
        $deck = $app.Presentations.Add(0)
        try {
            $deck.PageSetup.SlideWidth = 960
            $deck.PageSetup.SlideHeight = 540
            $slide = $deck.Slides.Add(1, 12)
            foreach ($i in 0..5) {
                $x = 70 + ($i % 2) * 420
                $y = 30 + [math]::Floor($i / 2) * 170
                $shape = $slide.Shapes.AddTextbox(1, $x, $y, 320, 140)
                $shape.Name = "StackedCase$i"
                $frame = $shape.TextFrame2
                $frame.AutoSize = 0
                $frame.WordWrap = -1
                $frame.MarginLeft = $frame.MarginRight = $frame.MarginTop = $frame.MarginBottom = 0
                $frame.TextRange.Text = 'ABCD甲乙丙丁'
                $frame.TextRange.Font.Name = @('Arial', 'Arial', 'Georgia', 'Georgia', 'Arial', 'Georgia')[$i]
                $frame.TextRange.Font.NameFarEast = '等线 Light'
                $frame.TextRange.Font.Size = 30
            }
            $deck.SaveAs($source, 24)
        } finally { $deck.Close() }
        # The two stacked directions share the same value in the PowerPoint COM API.
        $zip = [IO.Compression.ZipFile]::Open($source, [IO.Compression.ZipArchiveMode]::Update)
        try {
            $partName = 'ppt/slides/slide1.xml'
            $part = $zip.GetEntry($partName)
            $xml = [Xml.XmlDocument]::new()
            $xml.PreserveWhitespace = $true
            $stream = $part.Open()
            try { $xml.Load($stream) } finally { $stream.Dispose() }
            $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
            $ns.AddNamespace('a', 'http://schemas.openxmlformats.org/drawingml/2006/main')
            $ns.AddNamespace('p', 'http://schemas.openxmlformats.org/presentationml/2006/main')
            foreach ($i in 0..5) {
                $shape = $xml.SelectSingleNode("//p:sp[p:nvSpPr/p:cNvPr/@name='StackedCase$i']", $ns)
                $shape.SelectSingleNode('p:txBody/a:bodyPr', $ns).SetAttribute('vert', @('wordArtVert', 'wordArtVertRtl')[$i % 2])
                foreach ($run in $shape.SelectNodes('p:txBody/a:p/a:r/a:rPr', $ns)) {
                    $spacing = @(0, 300, 0, -200, 0, 0)[$i]
                    if ($spacing) { $run.SetAttribute('spc', $spacing.ToString()) }
                }
                if ($i -ge 4) {
                    $drawing = $ns.LookupNamespace('a')
                    $pPr = $xml.CreateElement('a', 'pPr', $drawing)
                    $line = $xml.CreateElement('a', 'lnSpc', $drawing)
                    $amount = $xml.CreateElement('a', @('spcPts', 'spcPct')[$i - 4], $drawing)
                    $amount.SetAttribute('val', @('4500', '110000')[$i - 4])
                    $null = $line.AppendChild($amount)
                    $null = $pPr.AppendChild($line)
                    $null = $shape.SelectSingleNode('p:txBody/a:p', $ns).PrependChild($pPr)
                }
            }
            $part.Delete()
            $stream = $zip.CreateEntry($partName).Open()
            try { $xml.Save($stream) } finally { $stream.Dispose() }
        } finally { $zip.Dispose() }
        $initial = (Get-FileHash -LiteralPath $source).Hash
        $deck = $app.Presentations.Open($source, -1, 0, 0)
        try {
            $cases = foreach ($shape in $deck.Slides.Item(1).Shapes) {
                $range = $shape.TextFrame2.TextRange
                $glyphs = for ($i = 1; $i -le $range.Text.Length; $i++) {
                    $glyph = $range.Characters($i, 1)
                    @{ text = $glyph.Text; x = $glyph.BoundLeft; y = $glyph.BoundTop }
                }
                @{ name = $shape.Name; glyphs = @($glyphs) }
            }
            @{ width = $deck.PageSetup.SlideWidth; height = $deck.PageSetup.SlideHeight; cases = @($cases) } |
                ConvertTo-Json -Depth 7 | Set-Content -LiteralPath (Join-Path $dir 'stacked-characters.json') -Encoding utf8NoBOM
        } finally { $deck.Close() }
        node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'stacked-text-directions'
        if ($LASTEXITCODE) { throw '堆叠文字布局与 PowerPoint 不符' }
        if ((Get-FileHash -LiteralPath $source).Hash -ne $initial) { throw '堆叠文字测试原件发生变化' }
        return
    }
    $modes = if ($TemplateOrientation) { 'template-text-orientation' } elseif ($TableTextLayout) { 'table-text-layout' } elseif ($SlideTextLayout) { 'slide-text-layout' } elseif ($TemplateLayout) { 'template-text-layout' } elseif ($TemplateAnchor) { 'template-text-anchor' } else { 'text-orientation', 'table-text-orientation', 'placeholder-orientation' }
    foreach ($mode in $modes) {
        $source = Join-Path $dir "$mode.pptx"
        $deck = $app.Presentations.Add(0)
        try {
            if ($mode -in 'template-text-anchor', 'template-text-layout', 'slide-text-layout') {
                $master = $deck.SlideMaster
                $layout = $master.CustomLayouts.Item(2)
                $master.Shapes.Title.TextFrame2.VerticalAnchor = 4
                $layout.Shapes.Title.Height = 125
                $layout.Shapes.Title.TextFrame2.VerticalAnchor = 1
                if ($TemplateLayout -or $SlideTextLayout) {
                    $master.Shapes.Title.TextFrame2.MarginLeft = 18
                    $master.Shapes.Title.TextFrame2.MarginTop = 11
                    $master.Shapes.Title.TextFrame2.WordWrap = -1
                    $layout.Shapes.Title.TextFrame2.MarginLeft = 6
                }
                $label = $master.Shapes.AddTextbox(1, 65, 200, 320, 90)
                $label.Name = 'Master alignment sample'
                $label.TextFrame2.TextRange.Text = '母版说明'
                $label.TextFrame2.MarginLeft = 13
                $slide = $deck.Slides.AddSlide(1, $layout)
                $slide.Shapes.Title.TextFrame2.TextRange.Text = '沿用版式的标题'
                if ($SlideTextLayout) {
                    $box = $slide.Shapes.AddTextbox(1, 84, 180, 160, 100)
                    $box.Name = 'Local textbox'
                    $box.TextFrame2.TextRange.Text = '这是一行可验证换行和留白行为的文本'
                    $box.TextFrame2.MarginLeft = 8
                    $box.TextFrame2.WordWrap = -1
                    $shape = $slide.Shapes.AddShape(9, 320, 180, 230, 130)
                    $shape.Name = 'Local ellipse'
                    $shape.TextFrame2.TextRange.Text = '形状文字'
                }
            } elseif ($mode -eq 'template-text-orientation') {
                $master = $deck.SlideMaster
                $layout = $master.CustomLayouts.Item(2)
                $layout.Shapes.Title.TextFrame2.Orientation = 3
                $layout.Shapes.Title.Height = 104.375
                $label = $master.Shapes.AddTextbox(1, 65, 200, 320, 90)
                $label.Name = 'Master orientation sample'
                $label.TextFrame2.TextRange.Text = '母版说明 ABC'
                $label.TextFrame2.MarginLeft = 13
                $slide = $deck.Slides.AddSlide(1, $layout)
                $slide.Shapes.Title.TextFrame2.TextRange.Text = '沿用母版 ABC'
                $slide.Shapes.Title.TextFrame2.TextRange.Font.Size = 44
            } elseif ($mode -eq 'placeholder-orientation') {
                $layout = $deck.SlideMaster.CustomLayouts.Item(2)
                $review = $layout.Duplicate()
                $review.Name = 'Review'
                $layout.Shapes.Title.TextFrame2.Orientation = 3
                $review.Shapes.Title.TextFrame2.Orientation = 4
                $slide = $deck.Slides.AddSlide(1, $layout)
                $slide.Shapes.Title.TextFrame2.TextRange.Text = '标题方向 ABC'
            } else {
                $slide = $deck.Slides.Add(1, 12)
                if ($mode -eq 'text-orientation') {
                    $shape = $slide.Shapes.AddShape(1, 60, 90, 220, 200)
                    $shape.TextFrame2.Orientation = 2
                    $shape.TextFrame2.TextRange.Text = '方向 ABC'
                    $shape.TextFrame2.MarginLeft = 13
                } elseif ($mode -eq 'table-text-layout') {
                    $table = $slide.Shapes.AddTable(2, 2, 55, 80, 520, 150).Table
                    $first = $table.Cell(1, 1).Shape.TextFrame2
                    $first.MarginLeft = 7
                    $first.MarginTop = 3
                    $first.MarginRight = 9
                    $first.TextRange.Text = '待验证换行与内边距的表格文字'
                    $neighbor = $table.Cell(1, 2).Shape.TextFrame2
                    $neighbor.MarginLeft = 15
                    $neighbor.TextRange.Text = '相邻单元格'
                } else {
                    $table = $slide.Shapes.AddTable(2, 2, 55, 80, 610, 330).Table
                    $table.Cell(1, 1).Shape.TextFrame2.Orientation = 2
                    $table.Cell(1, 1).Shape.TextFrame2.TextRange.Text = '列一 ABC'
                    $table.Cell(1, 2).Shape.TextFrame2.TextRange.Text = '横向'
                }
            }
            $deck.SaveAs($source, 24)
        } finally { $deck.Close() }

        if ($TableTextLayout) {
            $zip = [IO.Compression.ZipFile]::Open($source, [IO.Compression.ZipArchiveMode]::Update)
            try {
                $slidePart = $zip.GetEntry('ppt/slides/slide1.xml')
                $xml = [Xml.XmlDocument]::new()
                $xml.PreserveWhitespace = $true
                $stream = $slidePart.Open()
                try { $xml.Load($stream) } finally { $stream.Dispose() }
                $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
                $ns.AddNamespace('a', 'http://schemas.openxmlformats.org/drawingml/2006/main')
                $xml.SelectSingleNode('//a:tr[1]/a:tc[2]/a:txBody/a:bodyPr', $ns).SetAttribute('wrap', 'none')
                $slidePart.Delete()
                $stream = $zip.CreateEntry('ppt/slides/slide1.xml').Open()
                try { $xml.Save($stream) } finally { $stream.Dispose() }
            } finally { $zip.Dispose() }
        }

        $hash = (Get-FileHash -LiteralPath $source).Hash
        $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
        if ($LASTEXITCODE) { throw "$mode 画布验证失败" }
        if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw "$mode 测试原件发生变化" }
        $sample = ($result | ConvertFrom-Json).saved
        $reopened = $app.Presentations.Open($sample, -1, 0, 0)
        try {
            $slide = $reopened.Slides.Item(1)
            switch ($mode) {
                'template-text-anchor' {
                    $title = $slide.Shapes.Title.TextFrame2
                    $label = $slide.Design.SlideMaster.Shapes.Item('Master alignment sample').TextFrame2
                    $matches = $title.VerticalAnchor -eq 3 -and $title.TextRange.Text -ceq '沿用版式的标题' -and
                        $label.VerticalAnchor -eq 4 -and $label.MarginLeft -eq 13 -and $label.TextRange.Text -ceq '母版说明'
                }
                'template-text-layout' {
                    $title = $slide.Shapes.Title.TextFrame2
                    $label = $slide.Design.SlideMaster.Shapes.Item('Master alignment sample').TextFrame2
                    $matches = $title.MarginLeft -eq 36 -and $title.MarginTop -eq 0 -and
                        $title.MarginRight -eq 12 -and $title.MarginBottom -eq 10 -and
                        $title.WordWrap -eq -1 -and $title.TextRange.Text -ceq '沿用版式的标题' -and
                        $label.MarginLeft -eq 13 -and $label.WordWrap -eq 0 -and $label.TextRange.Text -ceq '母版说明'
                }
                'slide-text-layout' {
                    $title = $slide.Shapes.Title.TextFrame2
                    $box = $slide.Shapes.Item('Local textbox').TextFrame2
                    $shape = $slide.Shapes.Item('Local ellipse').TextFrame2
                    $added = $slide.Shapes.Item($slide.Shapes.Count).TextFrame2
                    $matches = $title.MarginLeft -eq 36 -and $title.MarginTop -eq 0 -and $title.WordWrap -eq -1 -and
                        $box.MarginLeft -eq 16 -and $box.MarginRight -eq 11 -and $box.WordWrap -eq 0 -and
                        $shape.MarginLeft -eq 10 -and $shape.WordWrap -eq 0 -and
                        $added.MarginTop -eq 8 -and $added.TextRange.Text -ceq '新增布局'
                }
                'table-text-layout' {
                    $table = $slide.Shapes.Item(1).Table
                    $first = $table.Cell(2, 1).Shape.TextFrame2
                    $neighbor = $table.Cell(2, 2).Shape.TextFrame2
                    $matches = $table.Rows.Count -eq 3 -and
                        $first.MarginLeft -eq 22 -and $first.MarginTop -eq 0 -and
                        $first.MarginRight -eq 9 -and $first.MarginBottom -eq 14 -and
                        $first.TextRange.Text -ceq '待验证换行与内边距的表格文字' -and
                        $neighbor.MarginLeft -eq 15 -and $neighbor.TextRange.Text -ceq '相邻单元格'
                }
                'text-orientation' {
                    $view = $slide.Shapes.Item(1).TextFrame2
                    $matches = $view.Orientation -eq 4 -and $view.MarginLeft -eq 13 -and
                        $view.TextRange.Text -ceq '方向 ABC'
                }
                'table-text-orientation' {
                    $table = $slide.Shapes.Item(1).Table
                    $view = $table.Cell(2, 1).Shape.TextFrame2
                    $neighbor = $table.Cell(2, 2).Shape.TextFrame2
                    $matches = $table.Rows.Count -eq 3 -and $view.Orientation -eq 4 -and
                        $view.TextRange.Text -ceq '列一 ABC' -and $neighbor.Orientation -eq 1 -and
                        $neighbor.TextRange.Text -ceq '横向'
                }
                'template-text-orientation' {
                    $title = $slide.Shapes.Title.TextFrame2
                    $layoutTitle = $slide.CustomLayout.Shapes.Title.TextFrame2
                    $master = $slide.Design.SlideMaster
                    $masterTitle = $master.Shapes.Title.TextFrame2
                    $label = $master.Shapes.Item('Master orientation sample').TextFrame2
                    $titleText = $title.TextRange
                    $characterPositions = for ($i = 1; $i -le $titleText.Text.Length; $i++) {
                        $character = $titleText.Characters($i, 1)
                        if ($character.Text -match '\S') { [math]::Round($character.BoundLeft, 2) }
                    }
                    $columns = @($characterPositions | Sort-Object -Unique)
                    # PowerPoint reports 6 for the wordArtVert fixture read from DrawingML.
                    $matches = $title.Orientation -eq 6 -and $layoutTitle.Orientation -eq 6 -and
                        $masterTitle.Orientation -eq 6 -and $title.TextRange.Text -ceq '沿用母版 ABC' -and
                        $columns.Count -eq 7 -and
                        $label.Orientation -eq 2 -and $label.MarginLeft -eq 13 -and
                        $label.TextRange.Text -ceq '母版说明 ABC'
                    if (!$matches) {
                        throw "PowerPoint 方向读回值：幻灯片 $($title.Orientation)，版式 $($layoutTitle.Orientation)，母版 $($masterTitle.Orientation)，母版文本框 $($label.Orientation)"
                    }
                }
                'placeholder-orientation' {
                    $view = $slide.Shapes.Title.TextFrame2
                    $matches = $slide.CustomLayout.Name -ceq 'Review' -and $view.Orientation -eq 4 -and
                        $view.TextRange.Text -ceq '标题方向 ABC'
                }
            }
            if (!$matches) { throw "$mode 的 PowerPoint 重开结果不符" }
        } finally { $reopened.Close() }
        [pscustomobject]@{ Mode = $mode; Source = $source; Saved = $sample; PowerPointReopened = $true } |
            ConvertTo-Json -Compress
    }
} finally {
    if (!$powerpointWasRunning -and $app.Presentations.Count -eq 0) { $app.Quit() }
}
