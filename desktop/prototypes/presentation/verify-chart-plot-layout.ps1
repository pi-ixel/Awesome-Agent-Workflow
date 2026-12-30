param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$Outer, [switch]$Gradient, [switch]$Pattern, [switch]$ChartArea, [switch]$LineGuides, [switch]$UpDownBars, [switch]$AxisLabels, [switch]$TickMarks, [switch]$Bubble, [switch]$Combination, [switch]$Secondary, [switch]$SwitchAxis, [switch]$MixedAxis, [switch]$SwitchLine, [switch]$SwitchType, [switch]$SecondaryCategory, [switch]$Automatic, [switch]$AreaAutomatic, [switch]$RoundedCorners, [switch]$AutomaticValueRange, [switch]$BarAutomaticValueRange, [switch]$Overlap)
$ErrorActionPreference = 'Stop'
if ($SecondaryCategory) { $Secondary = $true }
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $directory '原生绘图区.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
if ($Overlap) {
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') '系列重叠.pptx' $directory $edge 'chart-overlap' 'native'
    if ($LASTEXITCODE) { throw '系列重叠画布验收失败' }
    $report = $result | ConvertFrom-Json
    try {
        $native = foreach ($sample in @(
            @{ Path = $report.explicitOverlap; Column = 50 },
            @{ Path = $report.saved; Column = 0 }
        )) {
            $deck = $app.Presentations.Open($sample.Path, -1, 0, 0)
            try {
                $column = $deck.Slides.Item(1).Shapes.Item(1).Chart
                $bar = $deck.Slides.Item(2).Shapes.Item(1).Chart
                $columnOverlap = $column.ChartGroups(1).Overlap
                $barOverlap = $bar.ChartGroups(1).Overlap
                if ($column.ChartType -ne 51 -or $bar.ChartType -ne 57 -or
                    $column.SeriesCollection().Count -ne 2 -or $bar.SeriesCollection().Count -ne 2 -or
                    $columnOverlap -ne $sample.Column -or $barOverlap -ne -50) {
                    throw "PowerPoint 重开系列重叠不符：柱形图 $columnOverlap，条形图 $barOverlap"
                }
                [pscustomobject]@{ columnOverlap = $columnOverlap; barOverlap = $barOverlap }
            } finally { $deck.Close() }
        }
        $native | ConvertTo-Json | Tee-Object -FilePath (Join-Path $directory 'overlap-verification.json')
    } finally {
        Remove-Item -LiteralPath $report.saved, $report.explicitOverlap
    }
    return
}
if ($BarAutomaticValueRange) {
    $cases = @(
        @{ Kind=57; Width=210; Font=18; Bounds=@(-20,20,20) },
        @{ Kind=57; Width=320; Font=18; NoLegend=$true; Bounds=@(-10,10,5) },
        @{ Kind=57; Width=440; Font=18; Bounds=@(-10,10,5) },
        @{ Kind=57; Width=830; Font=18; Bounds=@(-8,10,2) },
        @{ Kind=57; Width=620; Font=14; Bounds=@(-8,10,2) },
        @{ Kind=57; Width=440; Font=24; Bounds=@(-10,10,10) },
        @{ Kind=58; Width=440; Font=18; Bounds=@(-10,20,10) },
        @{ Kind=58; Width=620; Font=18; Bounds=@(-10,15,5) },
        @{ Kind=57; Width=620; Font=18; SeriesValues=@(90,91,94,95); Bounds=@(86,96,2) },
        @{ Kind=57; Width=620; Font=18; SeriesValues=@(-10,-5,-4,-2); Bounds=@(-12,0,2) },
        @{ Kind=57; Width=620; Font=18; SeriesValues=@(0,0,0,0); Bounds=@(0,1,0.2) }
    )
    $deck = $app.Presentations.Add(0)
    try {
        foreach ($case in $cases) {
            $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
            $chart = $slide.Shapes.AddChart($case.Kind, 64, 54, $case.Width, 380).Chart
            $chart.HasLegend = !$case.NoLegend
            if ($chart.HasLegend) { $chart.Legend.Position = -4152 }
            $chart.Axes(2).TickLabels.Font.Size = $case.Font
            if ($case.SeriesValues) {
                while ($chart.SeriesCollection().Count -gt 1) { [void]$chart.SeriesCollection(2).Delete() }
                $chart.SeriesCollection(1).Values = [double[]]$case.SeriesValues
            } else {
                $chart.SeriesCollection(1).Values = @(7,-4,9,-6)
            }
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $hash = (Get-FileHash -LiteralPath $source).Hash
    $deck = $app.Presentations.Open($source,-1,0,0)
    try {
        $native = for ($index = 0; $index -lt $cases.Count; $index++) {
            $axis = $deck.Slides.Item($index + 1).Shapes.Item(1).Chart.Axes(2)
            $bounds = @($axis.MinimumScale, $axis.MaximumScale, $axis.MajorUnit)
            for ($i = 0; $i -lt $bounds.Count; $i++) {
                if ([Math]::Abs($bounds[$i] - $cases[$index].Bounds[$i]) -gt 1e-7) {
                    throw "PowerPoint 第 $($index + 1) 页自动数值轴为 $bounds"
                }
            }
            [pscustomobject]@{ bounds=$bounds }
        }
    } finally { $deck.Close() }
    ConvertTo-Json -InputObject @($native) -Depth 3 |
        Set-Content -LiteralPath (Join-Path $directory 'axis-ranges.json') -Encoding utf8
    $report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $directory $edge 'chart-auto-bar-value-range'
    if ($LASTEXITCODE) { throw '条形图自动数值轴验收失败' }
    if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '原始测试文稿改变' }
    $report
    return
}
if ($AutomaticValueRange) {
    $deck = $app.Presentations.Add(-1)
    $reopened = $null
    try {
        $slide = $deck.Slides.Add(1, 12)
        $cases = @(
            @{ Kind=51; Values=@(90,91,94,95); Range=@(87,96,1) },
            @{ Kind=4; Values=@(-90,-91,-94,-95); Range=@(-96,-87,1) },
            @{ Kind=51; Values=@(14,15,16,17); Range=@(0,18,2) },
            @{ Kind=4; Values=@(15,16,17,18); Range=@(13.5,18.5,0.5) },
            @{ Kind=51; Values=@(400,410,420,425); Range=@(385,430,5) },
            @{ Kind=4; Values=@(10,10.25,10.5,10.75); Range=@(9.6,11,0.2) },
            @{ Kind=51; Values=@(90,91,94,95); Range=@(0,100,20); Explicit=$true; Height=150 },
            @{ Kind=51; Values=@(90,91,94,95); Range=@(80,100,10); Height=125 },
            @{ Kind=51; Values=@(90,91,94,95); Range=@(85,100,5); Height=150 },
            @{ Kind=51; Values=@(90,91,94,95); Range=@(86,96,2); Height=200 },
            @{ Kind=51; Values=@(90,91,94,95); Range=@(87,96,1); Height=250 },
            @{ Kind=4; Values=@(1,2,3,5); Range=@(0,10,5); Height=150 },
            @{ Kind=4; Values=@(1,2,3,5); Range=@(0,6,2); Height=200 },
            @{ Kind=4; Values=@(1,2,3,5); Range=@(0,6,1); Height=225 },
            @{ Kind=51; Values=@(0,0,0,0); Range=@(0,1,1); Height=125 },
            @{ Kind=51; Values=@(0,0,0,0); Range=@(0,1,0.5); Height=150 },
            @{ Kind=51; Values=@(0,0,0,0); Range=@(0,1,0.2); Height=250 },
            @{ Kind=51; Values=@(0,0,0,0); Range=@(0,1,0.1); Height=390 }
        )
        foreach ($case in $cases) {
            $height = if ($case.Height) { $case.Height } else { 390 }
            $chart = $slide.Shapes.AddChart($case.Kind, 20, 20, 440, $height).Chart
            $chart.HasTitle = $false
            $chart.HasLegend = $false
            while ($chart.SeriesCollection().Count -gt 1) { [void]$chart.SeriesCollection(2).Delete() }
            if ($case.Explicit) {
                $axis = $chart.Axes(2)
                $axis.MinimumScale = 0
                $axis.MaximumScale = 100
                $axis.MajorUnit = 20
            }
        }
        # Keep the authoring deck open so the COM server stays alive while patching the saved copy.
        $deck.SaveCopyAs($source, 24)
        # 直接写入系列缓存，避免 PowerPoint 通过 COM 为叠放图表改值时偶发写空。
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [IO.Compression.ZipFile]::Open($source, [IO.Compression.ZipArchiveMode]::Update)
        try {
            for ($index=0; $index -lt $cases.Count; $index++) {
                $name = "ppt/charts/chart$($index+1).xml"
                $entry = $zip.GetEntry($name)
                $reader = [IO.StreamReader]::new($entry.Open())
                try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
                $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
                $ns.AddNamespace('c', 'http://schemas.openxmlformats.org/drawingml/2006/chart')
                $series = $xml.SelectSingleNode('//c:ser/c:val', $ns)
                $points = for ($point=0; $point -lt $cases[$index].Values.Count; $point++) {
                    $value = $cases[$index].Values[$point].ToString([CultureInfo]::InvariantCulture)
                    '<c:pt idx="{0}"><c:v>{1}</c:v></c:pt>' -f $point,$value
                }
                $series.InnerXml = '<c:numLit><c:formatCode>General</c:formatCode><c:ptCount val="{0}"/>{1}</c:numLit>' -f $points.Count,($points -join '')
                $entry.Delete()
                $writer = [IO.StreamWriter]::new($zip.CreateEntry($name).Open())
                try { $xml.Save($writer) } finally { $writer.Dispose() }
            }
        } finally { $zip.Dispose() }
        $hash = (Get-FileHash -LiteralPath $source).Hash
        $reopened = $app.Presentations.Open($source, -1, 0, 0)
        $slide = $reopened.Slides.Item(1)
        $native = for ($index=0; $index -lt $cases.Count; $index++) {
            $shape = $slide.Shapes.Item($index+1)
            $chart = $shape.Chart
            $axis = $chart.Axes(2)
            $bounds = @($axis.MinimumScale, $axis.MaximumScale, $axis.MajorUnit)
            for ($valueIndex=0; $valueIndex -lt 3; $valueIndex++) {
                if ([Math]::Abs($bounds[$valueIndex] - $cases[$index].Range[$valueIndex]) -gt 1e-7) {
                    throw "PowerPoint 重开第 $($index+1) 个图表的范围为 $bounds"
                }
            }
            [pscustomobject]@{ bounds=$bounds }
        }
    } finally {
        try { if ($reopened) { $reopened.Close() } }
        finally { $deck.Saved = -1; $deck.Close() }
    }
    $native | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath (Join-Path $directory 'axis-ranges.json') -Encoding utf8
    $report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $directory $edge 'chart-auto-value-range'
    if ($LASTEXITCODE) { throw '自动数值轴验收失败' }
    if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '原始测试文稿改变' }
    $report
    return
}
if ($RoundedCorners) {
    $deck = $app.Presentations.Add(-1)
    try {
        $deck.PageSetup.SlideWidth = 960
        $deck.PageSetup.SlideHeight = 540
        $slide = $deck.Slides.Add(1, 12)
        $deck.Slides.Add(2, 12) | Out-Null
        foreach ($frame in @(@(20,20,300,180), @(360,20,560,120), @(20,230,300,250), @(360,230,300,180))) {
            $area = $slide.Shapes.AddChart(51, $frame[0], $frame[1], $frame[2], $frame[3]).Chart.ChartArea
            $area.Format.Fill.Solid()
            $area.Format.Fill.ForeColor.RGB = 255
            $area.Format.Line.Visible = 0
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $report = $null
    try {
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [IO.Compression.ZipFile]::Open($source, [IO.Compression.ZipArchiveMode]::Update)
        try {
            for ($index = 1; $index -le 3; $index++) {
                $name = "ppt/charts/chart$index.xml"
                $entry = $zip.GetEntry($name)
                $reader = [IO.StreamReader]::new($entry.Open())
                try { $xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
                $corner = '<c:roundedCorners val="1"/>'
                if ($xml -match '<c:roundedCorners\b[^>]*/>') {
                    $xml = $xml -replace '<c:roundedCorners\b[^>]*/>', $corner
                } else {
                    $xml = $xml.Replace('<c:chart>', "$corner<c:chart>")
                }
                $entry.Delete()
                $writer = [IO.StreamWriter]::new($zip.CreateEntry($name).Open())
                try { $writer.Write($xml) } finally { $writer.Dispose() }
            }
        } finally { $zip.Dispose() }

        $hash = (Get-FileHash -LiteralPath $source).Hash
        $json = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $directory $edge 'chart-rounded-corners'
        if ($LASTEXITCODE) { throw '图表区圆角验收失败' }
        $report = $json | ConvertFrom-Json
        if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '原始测试文稿改变' }

        Add-Type -AssemblyName System.Drawing
        foreach ($case in @(@($source,$false,$true,'PowerPoint 原件.png'),
                            @($report.saved,$true,$false,'PowerPoint 重开.png'))) {
            $deck = $app.Presentations.Open($case[0], -1, 0, 0)
            $image = Join-Path $directory $case[3]
            try {
                $deck.Slides.Item(1).Export($image, 'PNG', 1920, 1080)
                if ($case[0] -eq $report.saved -and !$deck.Slides.Item(2).Shapes.Item(1).HasChart) {
                    throw 'CLI 新建的图表未保存'
                }
            } finally { $deck.Close() }
            $bitmap = [Drawing.Bitmap]::new($image)
            try {
                foreach ($point in @(@(40,40,$case[1]), @(720,460,$case[2]))) {
                    $x = $point[0]
                    $y = $point[1]
                    if (($bitmap.GetPixel($x+2,$y+2).G -lt 100) -ne $point[2] -or
                        $bitmap.GetPixel($x+27,$y+2).G -ge 100) { throw 'PowerPoint 图表区圆角像素不符' }
                }
            } finally { $bitmap.Dispose() }
        }
        [pscustomobject]@{Radii=$report.radii; SourceUnchanged=$true; PowerPointReopen=$true} | ConvertTo-Json -Compress
    } finally {
        if ($report.saved) { Remove-Item -LiteralPath $report.saved }
        Remove-Item -LiteralPath $source
    }
    return
}
if ($Automatic -or $AreaAutomatic) {
    $deck = $app.Presentations.Add(-1)
    try {
        $slide = $deck.Slides.Add(1, 12)
        $cases = if ($AreaAutomatic) {
            ,@(@(1,740,392,-4107),@(76,740,392,-4107),@(77,740,392,-4107),
              @(1,330,240,-4107),@(76,330,240,-4107),@(77,330,240,-4107))
        } else {
            ,@(
            @(51, 220, 220, -4152), @(4, 220, 220, -4152),
            @(51, 420, 260, -4152), @(4, 420, 260, -4152),
            @(51, 220, 220, -4107), @(4, 420, 260, -4107),
            @(51, 220, 220, 0), @(4, 420, 260, 0),
            @(4, 260, 220, -4152), @(4, 340, 260, -4152)
            )
        }
        $native = foreach ($case in $cases) {
            $chart = $slide.Shapes.AddChart($case[0], 20, 20, $case[1], $case[2]).Chart
            $chart.HasTitle = $false
            $chart.HasLegend = $case[3] -ne 0
            if ($chart.HasLegend) { $chart.Legend.Position = $case[3] }
            if ($AreaAutomatic) {
                $chart.Legend.Font.Size = 16
                $chart.Axes(1).TickLabels.Font.Size = 16
                $chart.Axes(2).TickLabels.Font.Size = 16
                $chart.Axes(1).AxisBetweenCategories = $false
                $series = $chart.SeriesCollection()
                while ($series.Count -gt 2) { $series.Item($series.Count).Delete() }
                $series.Item(1).Name = 'Plan'
                $series.Item(2).Name = 'Done'
                $series.Item(1).XValues = $series.Item(2).XValues = @('Q1','Q2','Q3','Q4')
                $series.Item(1).Values = @(3,6,4,8)
                $series.Item(2).Values = @(5,4,6,3)
            }
            $plot = $chart.PlotArea
            [pscustomobject]@{ Bounds = @($plot.InsideLeft, $plot.InsideTop, $plot.InsideWidth, $plot.InsideHeight) }
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
    $report = $null
    try {
        $hash = (Get-FileHash -LiteralPath $source).Hash
        $json = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $directory $edge 'chart-auto-layout'
        if ($LASTEXITCODE) { throw '自动绘图区验收失败' }
        $report = $json | ConvertFrom-Json
        if ($report.charts.Count -ne $native.Count) { throw '图表数与原生文稿不一致' }
        $edgeErrors = @()
        $maxError = 0.0
        for ($index = 0; $index -lt $native.Count; $index++) {
            $actual = $report.charts[$index].plot
            $expected = $native[$index].Bounds
            $x = $actual[0] * 0.75 - $expected[0]
            $y = $actual[1] * 0.75 - $expected[1]
            $w = $actual[2] * 0.75 - $expected[2]
            $h = $actual[3] * 0.75 - $expected[3]
            $edgeErrors += ,@($x,$y,($x+$w),($y+$h)).ForEach({ [Math]::Round($_, 2) })
            foreach ($errorPt in @($x,$y,$w,$h)) {
                $maxError = [Math]::Max($maxError, [Math]::Abs($errorPt))
            }
        }
        if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '原始测试文稿改变' }
        if ($AreaAutomatic) {
            [pscustomobject]@{ Charts = $native.Count; MaxErrorPt = [Math]::Round($maxError, 2); EdgeErrorsPt = $edgeErrors } |
                ConvertTo-Json -Depth 4 | Tee-Object -FilePath (Join-Path $directory 'area-layout-verification.json')
            if ($maxError -gt 10) { throw "面积图绘图区与 PowerPoint 的最大偏差为 $maxError pt" }
            return
        }
        if ($maxError -gt 4) {
            $edges = $edgeErrors | ConvertTo-Json -Compress
            throw "绘图区与 PowerPoint 的最大偏差为 $maxError pt，按左、上、右、下 $edges"
        }
        foreach ($index in @(1,3,8,9)) {
            $expectedLines = if ($index -eq 1) { 2 } else { 1 }
            if ([Math]::Abs($report.charts[$index].lineKeyPt - 12) -gt 0.2 -or
                $report.charts[$index].firstLegendLines -ne $expectedLines) {
                throw "第 $($index+1) 个图表的图例标记或换行不符：$($report.charts[$index] | ConvertTo-Json -Compress)"
            }
        }
        if ($report.charts[4].legendRows -ne 2 -or $report.charts[5].legendRows -ne 1) {
            throw '底部图例未按图表宽度换行'
        }
        [pscustomobject]@{ Charts = $native.Count; MaxErrorPt = [Math]::Round($maxError, 2); BottomLegendRows = @(2, 1); EdgeErrorsPt = $edgeErrors; Work = Split-Path -Parent $report.sample } | ConvertTo-Json -Compress
    } finally {
        if ($report.sample) { Remove-Item -LiteralPath $report.sample }
        Remove-Item -LiteralPath $source
    }
    return
}
$deck = $app.Presentations.Add(-1)
try {
    $chartType = if ($Bubble) { 15 } elseif ($LineGuides -or $UpDownBars) { 65 } else { 51 }
    $chart = $deck.Slides.Add(1, 12).Shapes.AddChart($chartType, 32, 24, 560, 360).Chart
    if ($Combination -or $Secondary -or $SwitchAxis -or $MixedAxis -or $SwitchLine -or $SwitchType) {
        $line = $chart.SeriesCollection(3)
        $line.ChartType = 65
        $line.AxisGroup = if ($Secondary -or $SwitchAxis -or $MixedAxis -or $SwitchLine -or $SwitchType) { 2 } else { 1 }
        $line.ApplyDataLabels(2)
    }
    if ($Secondary -or $SwitchAxis -or $MixedAxis -or $SwitchLine -or $SwitchType) {
        $axis = $chart.Axes(2, 2)
        $axis.MinimumScale = 0
        $axis.MaximumScale = 25
        $axis.MajorUnit = 5
        $axis.TickLabels.NumberFormat = '0.0'
        $axis.HasTitle = $true
        $axis.AxisTitle.Text = '趋势'
    }
    if ($SecondaryCategory) {
        $chart.GetType().InvokeMember('HasAxis', [Reflection.BindingFlags]::SetProperty, $null, $chart, @(1, 2, $true)) | Out-Null
        $category = $chart.Axes(1, 2)
        $category.HasTitle = $true
        $category.AxisTitle.Text = '次类别'
        $category.TickLabelPosition = -4127
    }
    if ($SwitchAxis) {
        $shared = $deck.Slides.Item(1).Shapes.AddChart(51, 360, 120, 460, 300).Chart
        $shared.SeriesCollection(3).ChartType = 65
        $shared.SeriesCollection(3).AxisGroup = 1
    }
    if ($Bubble) {
        $third = $chart.SeriesCollection(1).Points(3)
        $third.Format.Fill.Solid()
        $third.Format.Fill.ForeColor.RGB = 0x336699
    }
    if ($TickMarks) {
        $chart.Axes(1).MajorTickMark = 3
        $chart.Axes(2).MajorTickMark = 2
        $chart.Axes(2).MinorTickMark = 4
        $chart.Axes(2).HasMinorGridlines = $false
        $crossing = $deck.Slides.Add(2, 12).Shapes.AddChart(57, 32, 24, 560, 360).Chart
        $crossing.Axes(2).MinimumScale = 0
        $crossing.Axes(2).MaximumScale = 8
        $crossing.Axes(2).MajorUnit = 2
        $crossing.Axes(2).MajorTickMark = 3
        $crossing.Axes(2).Format.Line.ForeColor.RGB = 0x885522
        $crossing.Axes(1).MajorTickMark = 3
        $crossing.Axes(1).TickLabelPosition = -4134
        $crossing.Axes(1).ReversePlotOrder = $true
    }
    if ($AxisLabels) {
        $labels = $chart.Axes(1).TickLabels
        $labels.Orientation = -30
        $labels.Offset = 150
        $labels.Font.Size = 13
    }
    if ($LineGuides) {
        $group = $chart.ChartGroups(1)
        $group.HasDropLines = $true
        $group.HasHiLoLines = $true
        $group.DropLines.Format.Line.ForeColor.RGB = 0x334488
        $group.HiLoLines.Format.Line.ForeColor.RGB = 0xAA2277
    }
    if ($UpDownBars) {
        $group = $chart.ChartGroups(1)
        $group.HasUpDownBars = $true
        $group.UpBars.Format.Fill.ForeColor.RGB = 0x668844
        $group.DownBars.Format.Fill.ForeColor.RGB = 0x992233
    }
    if ($ChartArea) {
        $chart.ChartArea.Format.Fill.Solid()
        $chart.ChartArea.Format.Fill.ForeColor.RGB = 0xBBAA99
        $chart.ChartArea.Format.Line.Visible = -1
        $chart.ChartArea.Format.Line.ForeColor.RGB = 0xCC2200
    }
    $chart.PlotArea.Format.Fill.Solid()
    $chart.PlotArea.Format.Fill.ForeColor.RGB = 0xFFEEDD
    if ($Gradient) {
        $chart.PlotArea.Format.Fill.BackColor.RGB = 0x332211
        $chart.PlotArea.Format.Fill.TwoColorGradient(1, 1)
    }
    if ($Pattern) {
        $chart.PlotArea.Format.Fill.BackColor.RGB = 0x332211
        $chart.PlotArea.Format.Fill.Patterned(1)
    }
    $chart.PlotArea.Format.Line.Visible = -1
    $chart.PlotArea.Format.Line.ForeColor.RGB = 0x554433
    if ($Outer) {
        $chart.PlotArea.Left = 80
        $chart.PlotArea.Top = 50
        $chart.PlotArea.Width = 340
        $chart.PlotArea.Height = 230
    } else {
        $chart.PlotArea.InsideLeft = 82
        $chart.PlotArea.InsideTop = 38
        $chart.PlotArea.InsideWidth = 338
        $chart.PlotArea.InsideHeight = 230
    }
    $deck.SaveAs($source, 24)
} finally { $deck.Close() }
if ($TickMarks) {
    $deck = $app.Presentations.Open($source, 0, 0, 0)
    try {
        $crossing = $deck.Slides.Item(2).Shapes.Item(1).Chart
        $crossing.Axes(1).CrossesAt = 3
        $deck.Save()
    } finally { $deck.Close() }
}
if ($MixedAxis -or $SwitchLine -or $SwitchType) {
    $deck = $app.Presentations.Open($source, 0, 0, 0)
    try {
        $chart = $deck.Slides.Item(1).Shapes.Item(1).Chart
        $second = $chart.SeriesCollection(2)
        $second.ChartType = 65
        if ($SwitchLine -or $SwitchType) {
            $second.ApplyDataLabels(2)
            $second.Points(1).DataLabel.Text = '原有折线标注'
        }
        $primary = $chart.Axes(2, 1)
        $primary.MinimumScale = 0
        $primary.MaximumScale = 10
        $deck.Save()
    } finally { $deck.Close() }
}
$hash = (Get-FileHash -LiteralPath $source).Hash
$mode = if ($SecondaryCategory) { 'chart-secondary-category' } elseif ($SwitchType) { 'chart-switch-type' } elseif ($SwitchLine) { 'chart-switch-line' } elseif ($MixedAxis) { 'chart-mixed-axis' } elseif ($SwitchAxis) { 'chart-switch-axis' } elseif ($Secondary) { 'chart-secondary-axis' } elseif ($Combination) { 'chart-combination' } elseif ($Bubble) { 'chart-bubble' } elseif ($TickMarks) { 'chart-axis-tick-marks' } elseif ($AxisLabels) { 'chart-axis-label-placement' }
    elseif ($UpDownBars) { 'chart-up-down-bars' } elseif ($LineGuides) { 'chart-line-guides' } elseif ($ChartArea) { 'chart-area-fill' }
    elseif ($Pattern) { 'chart-plot-pattern' } elseif ($Gradient) { 'chart-plot-gradient' }
    elseif ($Outer) { 'chart-outer-plot-layout' } else { 'chart-plot-layout' }
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $directory $edge $mode
if ($LASTEXITCODE) { throw '绘图区验收失败' }
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '原始测试文稿改变' }
$report = $result | ConvertFrom-Json
$deck = $app.Presentations.Open($report.saved, -1, 0, 0)
try {
    $frame = $deck.Slides.Item(1).Shapes.Item(1)
    $plot = $frame.Chart.PlotArea
    if ($SecondaryCategory) {
        $category = $frame.Chart.Axes(1, 2)
        if ($category.AxisTitle.Text -ne '分类（次轴）' -or !$category.ReversePlotOrder -or
            $category.TickLabelPosition -ne -4134 -or $frame.Chart.Axes(1, 1).ReversePlotOrder) {
            throw 'PowerPoint 重开后次类别轴标题、顺序或标签位置不符'
        }
        $created = $deck.Slides.Item(1).Shapes.Item(2).Chart.Axes(1, 2)
        if ($created.AxisTitle.Text -ne '新建次类别' -or $created.TickLabelPosition -ne -4127) {
            throw 'PowerPoint 重开后新建次类别轴有误'
        }
        [pscustomobject]@{ saved=$report.saved; category=$category.AxisTitle.Text; authored=$created.AxisTitle.Text } | ConvertTo-Json -Compress
        return
    }
    if ($SwitchLine -or $SwitchType) {
        $chart = $frame.Chart
        $series = $chart.SeriesCollection()
        if ($series.Count -ne 3 -or $series.Item(1).AxisGroup -ne 1 -or
            $series.Item(2).AxisGroup -ne 2 -or $series.Item(3).AxisGroup -ne 1 -or
            $series.Item(2).Points(1).DataLabel.Text -ne '原有折线标注' -or $chart.Axes(2, 2).MaximumScale -ne 40) {
            throw 'PowerPoint 重开后单条折线迁移、原有标签或尺度不符'
        }
        if ($SwitchType -and ($series.Item(1).ChartType -ne 65 -or $series.Item(2).ChartType -ne 65 -or
            $series.Item(3).ChartType -ne 51)) {
            throw 'PowerPoint 重开后切换的系列类型或顺序不符'
        }
        $original = [IO.Compression.ZipFile]::OpenRead($source)
        $saved = [IO.Compression.ZipFile]::OpenRead($report.saved)
        try {
            $book = $original.Entries | Where-Object FullName -Like 'ppt/embeddings/*.xlsx' | Select-Object -First 1
            $a = $book.Open()
            $b = $saved.GetEntry($book.FullName).Open()
            try {
                if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($a)) -ne
                    [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($b))) {
                    throw '单条折线迁移修改了内嵌工作簿'
                }
            } finally { $a.Dispose(); $b.Dispose() }
        } finally { $original.Dispose(); $saved.Dispose() }
        [pscustomobject]@{ saved=$report.saved; line2=$series.Item(2).AxisGroup; line3=$series.Item(3).AxisGroup } | ConvertTo-Json -Compress
        return
    }
    if ($MixedAxis) {
        $chart = $frame.Chart
        $series = $chart.SeriesCollection()
        if ($series.Count -ne 3 -or $series.Item(1).ChartType -ne 51 -or $series.Item(1).AxisGroup -ne 1 -or
            $series.Item(2).ChartType -ne 65 -or $series.Item(2).AxisGroup -ne 1 -or
            $series.Item(3).ChartType -ne 65 -or $series.Item(3).AxisGroup -ne 2 -or
            @($series.Item(2).Values)[0] -ne 7 -or @($series.Item(3).Values)[0] -ne 18 -or
            $series.Item(2).DataLabels().Font.Size -ne 11 -or $series.Item(3).DataLabels().Font.Size -ne 13 -or
            $chart.Axes(2, 1).MaximumScale -ne 10 -or $chart.Axes(2, 2).MaximumScale -ne 30) {
            throw 'PowerPoint 重开后主次轴折线的分组、数据或样式不符'
        }
        $authored = $deck.Slides.Item(1).Shapes.Item(2).Chart
        $created = $deck.Slides.Item(1).Shapes.Item(3).Chart
        $assignments = @{}
        for ($i = 1; $i -le $authored.SeriesCollection().Count; $i++) {
            $item = $authored.SeriesCollection($i)
            $assignments[$item.Name] = $item.AxisGroup
        }
        if ($assignments.Count -ne 4 -or $assignments['柱形'] -ne 1 -or $assignments['右一'] -ne 2 -or
            $assignments['左线'] -ne 1 -or $assignments['右二'] -ne 2 -or $authored.Axes(2, 2).MaximumScale -ne 100 -or
            $created.SeriesCollection().Count -ne 3 -or $created.SeriesCollection(1).ChartType -ne 51 -or
            $created.SeriesCollection(2).AxisGroup -ne 1 -or $created.SeriesCollection(3).AxisGroup -ne 2) {
            throw 'PowerPoint 重开后新建的主次轴分组不符'
        }
        [pscustomobject]@{ saved=$report.saved; primary=$series.Item(2).AxisGroup; secondary=$series.Item(3).AxisGroup } | ConvertTo-Json -Compress
        return
    }
    if ($SwitchAxis) {
        $dual = $deck.Slides.Item(1).Shapes.Item(2).Chart
        if ($frame.Chart.SeriesCollection(3).AxisGroup -ne 1 -or $frame.Chart.SeriesCollection(3).ChartType -ne 65 -or
            $dual.SeriesCollection(1).AxisGroup -ne 1 -or $dual.SeriesCollection(3).AxisGroup -ne 2 -or
            $dual.SeriesCollection(3).ChartType -ne 65 -or $dual.Axes(2, 2).MaximumScale -ne 40) {
            throw 'PowerPoint 重开后折线系列的轴分组或尺度不符'
        }
        $original = [IO.Compression.ZipFile]::OpenRead($source)
        $saved = [IO.Compression.ZipFile]::OpenRead($report.saved)
        try {
            $books = @($original.Entries | Where-Object FullName -Like 'ppt/embeddings/*.xlsx')
            if ($books.Count -ne 2) { throw '测试文稿缺少两份工作簿' }
            foreach ($book in $books) {
                $old = $book.Open()
                $next = $saved.GetEntry($book.FullName).Open()
                try {
                    if ([Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($old)) -ne
                        [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($next))) {
                        throw '切换坐标轴改动了内嵌工作簿'
                    }
                } finally { $old.Dispose(); $next.Dispose() }
            }
        } finally { $original.Dispose(); $saved.Dispose() }
        [pscustomobject]@{ saved=$report.saved; firstLineAxis=$frame.Chart.SeriesCollection(3).AxisGroup; secondLineAxis=$dual.SeriesCollection(3).AxisGroup } | ConvertTo-Json -Compress
        return
    }
    if ($Secondary) {
        $chart = $frame.Chart
        $axis = $chart.Axes(2, 2)
        $line = $chart.SeriesCollection(3)
        if ($line.ChartType -ne 65 -or $line.AxisGroup -ne 2 -or (@($line.Values)[0] -ne 20) -or
            $chart.SeriesCollection(1).AxisGroup -ne 1 -or $axis.MinimumScale -ne 0 -or
            $axis.MaximumScale -ne 50 -or $axis.MajorUnit -ne 10 -or !$axis.ReversePlotOrder -or
            $axis.AxisTitle.Text -ne '趋势（次轴）' -or $axis.TickLabels.NumberFormat -ne '0.00' -or
            $axis.TickLabels.Font.Size -ne 14 -or $axis.TickLabels.Font.Color -ne 0x446622) {
            throw 'PowerPoint 重开后次坐标轴的数据或设置不符'
        }
        $cliChart = $deck.Slides.Item(1).Shapes.Item(2).Chart
        $uiChart = $deck.Slides.Item(1).Shapes.Item(3).Chart
        $cliAxis = $cliChart.Axes(2, 2)
        if ($cliChart.SeriesCollection(1).AxisGroup -ne 1 -or $cliChart.SeriesCollection(2).AxisGroup -ne 2 -or
            $cliChart.Axes(2, 1).MaximumScale -ne 10 -or $cliAxis.MaximumScale -ne 80 -or
            $cliAxis.MajorUnit -ne 20 -or $cliAxis.AxisTitle.Text -ne '读数' -or
            $cliAxis.TickLabels.Font.Size -ne 11 -or $cliChart.Axes(2,1).TickLabels.Font.Size -ne 11 -or
            $uiChart.SeriesCollection(1).AxisGroup -ne 1 -or $uiChart.SeriesCollection(2).AxisGroup -ne 2) {
            throw 'PowerPoint 重开后新建的双轴图分组或轴设置不符'
        }
        [pscustomobject]@{ saved=$report.saved; secondaryMax=$axis.MaximumScale; lineAxis=$line.AxisGroup } | ConvertTo-Json -Compress
        return
    }
    if ($Combination) {
        $series = $frame.Chart.SeriesCollection()
        if ($series.Count -ne 3 -or $series.Item(1).ChartType -ne 51 -or $series.Item(2).ChartType -ne 51 -or
            $series.Item(3).ChartType -ne 65 -or $series.Item(3).AxisGroup -ne 1 -or
            (@($series.Item(1).Values)[0] -ne 12) -or (@($series.Item(3).Values)[0] -ne 31) -or
            !$series.Item(3).DataLabels().ShowValue) {
            throw 'PowerPoint 重开后组合图的分组、值或标签不符'
        }
        if ($frame.Chart.ChartTitle.Text -ne '交付进度组合图' -or $frame.Chart.Legend.Position -ne -4160 -or
            $frame.Chart.Axes(2).MaximumScale -ne 36 -or $frame.Chart.Legend.LegendEntries().Count -ne 2 -or
            $series.Item(1).Format.Fill.ForeColor.RGB -ne 0x674823 -or
            $series.Item(3).Format.Line.ForeColor.RGB -ne 0x225577 -or
            $series.Item(3).MarkerStyle -ne 2 -or $series.Item(3).MarkerSize -ne 9 -or
            $series.Item(1).DataLabels().Font.Size -ne 11 -or $series.Item(3).DataLabels().Font.Size -ne 13 -or
            $series.Item(3).Points(1).DataLabel.Text -ne '折线重点') {
            throw 'PowerPoint 重开后组合图的标题、图例、系列颜色、标记或数据标签样式不符'
        }
        $authored = $deck.Slides.Item(1).Shapes.Item(2).Chart.SeriesCollection()
        $fromEditor = $deck.Slides.Item(1).Shapes.Item(3).Chart.SeriesCollection()
        if ($authored.Count -ne 3 -or $authored.Item(1).ChartType -ne 51 -or $authored.Item(2).ChartType -ne 51 -or
            $authored.Item(3).ChartType -ne 65 -or !$authored.Item(3).Smooth -or !$authored.Item(3).DataLabels().ShowValue -or
            (@($authored.Item(3).Values) -join ',') -ne '5,7' -or
            $fromEditor.Count -ne 2 -or $fromEditor.Item(1).ChartType -ne 51 -or $fromEditor.Item(2).ChartType -ne 65) {
            throw 'PowerPoint 重开后，新建组合图的系列或设置不符'
        }
        $zip = [IO.Compression.ZipFile]::OpenRead($report.saved)
        try {
            $bookEntry = $zip.GetEntry('ppt/embeddings/Microsoft_Excel_Worksheet.xlsx')
            $book = [IO.Compression.ZipArchive]::new($bookEntry.Open())
            try {
                $reader = [IO.StreamReader]::new($book.GetEntry('xl/worksheets/sheet1.xml').Open())
                try { [xml]$sheet = $reader.ReadToEnd() } finally { $reader.Dispose() }
                $columnValue = $sheet.SelectSingleNode("//*[local-name()='c'][@r='B2']/*[local-name()='v']").InnerText
                $lineValue = $sheet.SelectSingleNode("//*[local-name()='c'][@r='D2']/*[local-name()='v']").InnerText
                if ($columnValue -ne '12' -or $lineValue -ne '31') { throw '组合图的内嵌工作簿值不符' }
            } finally { $book.Dispose() }
        } finally { $zip.Dispose() }
        [pscustomobject]@{ saved=$report.saved; columnValue=$columnValue; lineValue=$lineValue; lineType=$series.Item(3).ChartType } | ConvertTo-Json -Compress
        return
    }
    if ($Bubble) {
        $group = $frame.Chart.ChartGroups(1)
        $added = $deck.Slides.Item(1).Shapes.Item(2).Chart
        $addedInEditor = $deck.Slides.Item(1).Shapes.Item(3).Chart
        if ($frame.Chart.ChartType -ne 15 -or $added.ChartType -ne 15 -or $addedInEditor.ChartType -ne 15 -or
            $group.BubbleScale -ne 150 -or !$group.ShowNegativeBubbles -or
            $group.SizeRepresents -ne 2 -or $added.ChartGroups(1).BubbleScale -ne 75) {
            throw "PowerPoint 重开的气泡图类型或设置不同，比例 $($group.BubbleScale)，计算方式 $($group.SizeRepresents)"
        }
        foreach ($chart in $frame.Chart, $added) {
            if (!$chart.SeriesCollection(1).DataLabels().ShowBubbleSize) {
                throw 'PowerPoint 重开后未显示气泡尺寸标签'
            }
        }
        $first = $frame.Chart.SeriesCollection(1).Points(1)
        $third = $frame.Chart.SeriesCollection(1).Points(3)
        $newPoint = $added.SeriesCollection(1).Points(2)
        if ($first.Format.Fill.ForeColor.RGB -ne 0x2255AA -or $first.Format.Line.ForeColor.RGB -ne 0x447722 -or
            $first.Format.Line.Weight -ne 2 -or $third.Format.Fill.ForeColor.RGB -ne 0x336699 -or
            $newPoint.Format.Fill.ForeColor.RGB -ne 0x885522) {
            throw 'PowerPoint 重开的气泡填充或描边不正确'
        }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [IO.Compression.ZipFile]::OpenRead($report.saved)
        try {
            $reader = [IO.StreamReader]::new($zip.GetEntry('ppt/charts/chart1.xml').Open())
            try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
            $sizes = @($xml.SelectNodes('//*[local-name()="bubbleSize"]//*[local-name()="v"]') | ForEach-Object InnerText)
            if (($sizes -join ',') -ne '20,-5,10') { throw '重开的气泡尺寸缓存与编辑值不符' }
            $workbookSizes = foreach ($expected in @('20,-5,10', '4,9,16')) {
                $chartPart = if ($expected -eq '20,-5,10') { $zip.GetEntry('ppt/charts/chart1.xml') } else {
                    $zip.Entries | Where-Object FullName -Like 'ppt/charts/chart-*.xml' | Where-Object {
                        $reader = [IO.StreamReader]::new($_.Open())
                        try { $reader.ReadToEnd().Contains('观察') } finally { $reader.Dispose() }
                    } | Select-Object -First 1
                }
                $rels = $zip.GetEntry("ppt/charts/_rels/$($chartPart.Name).rels")
                $reader = [IO.StreamReader]::new($rels.Open())
                try { [xml]$relationships = $reader.ReadToEnd() } finally { $reader.Dispose() }
                $target = $relationships.Relationships.Relationship.Target
                $bookPath = [uri]::new([uri]"file:///$($chartPart.FullName)", $target).AbsolutePath.TrimStart('/')
                $book = [IO.Compression.ZipArchive]::new($zip.GetEntry($bookPath).Open())
                try {
                    $reader = [IO.StreamReader]::new($book.GetEntry('xl/worksheets/sheet1.xml').Open())
                    try { [xml]$sheet = $reader.ReadToEnd() } finally { $reader.Dispose() }
                    $range = $sheet.SelectSingleNode("//*[local-name()='dimension']").GetAttribute('ref')
                    $values = foreach ($cell in 'C2','C3','C4') {
                        $sheet.SelectSingleNode("//*[local-name()='c'][@r='$cell']/*[local-name()='v']").InnerText
                    }
                    if ($range -ne 'A1:C4' -or ($values -join ',') -ne $expected) {
                        throw "内嵌工作簿 $bookPath 的范围或尺寸不正确：$range，$($values -join ',')"
                    }
                    $values -join ','
                } finally { $book.Dispose() }
            }
        } finally { $zip.Dispose() }
        [pscustomobject]@{ saved=$report.saved; sizes=$sizes; workbookSizes=$workbookSizes; scale=$group.BubbleScale } | ConvertTo-Json -Compress
        return
    }
    if ($TickMarks) {
        $category = $frame.Chart.Axes(1)
        $value = $frame.Chart.Axes(2)
        $added = $deck.Slides.Item(1).Shapes.Item(2).Chart
        $bar = $deck.Slides.Item(1).Shapes.Item(3).Chart
        $crossing = $deck.Slides.Item(2).Shapes.Item(1).Chart
        if ($category.MajorTickMark -ne 2 -or $value.MajorTickMark -ne 3 -or $value.MinorTickMark -ne -4142 -or
            $value.HasMinorGridlines -or $added.Axes(1).MajorTickMark -ne 4 -or
            $added.Axes(2).MinorTickMark -ne 2 -or $bar.Axes(1).MajorTickMark -ne 3) {
            throw 'PowerPoint 重开的坐标轴刻度线或网格线状态不同'
        }
        if ($crossing.Axes(1).CrossesAt -ne 3 -or !$crossing.Axes(1).ReversePlotOrder -or
            $crossing.Axes(2).MajorTickMark -ne 3 -or
            $crossing.Axes(1).TickLabelPosition -ne -4134) {
            throw 'PowerPoint 重开后水平条形图的轴交叉或标签设置不同'
        }
        [pscustomobject]@{ saved=$report.saved; major=$value.MajorTickMark; minor=$value.MinorTickMark } | ConvertTo-Json -Compress
        return
    }
    if ($AxisLabels) {
        $original = $frame.Chart.Axes(1).TickLabels
        $added = $deck.Slides.Item(1).Shapes.Item(2).Chart.Axes(1).TickLabels
        $originalValue = $frame.Chart.Axes(2).TickLabels.Font
        $addedValue = $deck.Slides.Item(1).Shapes.Item(2).Chart.Axes(2).TickLabels.Font
        if ($original.Orientation -ne -35 -or $original.Offset -ne 180 -or $original.Font.Size -ne 17 -or
            $original.Font.Name -ne 'Times New Roman' -or $original.Font.Color -ne 0x996633 -or
            $originalValue.Size -ne 12 -or $originalValue.Color -ne 0x442288 -or
            $added.Orientation -ne 20 -or $added.Offset -ne 140 -or $added.Font.Size -ne 10 -or
            $addedValue.Size -ne 10) {
            throw "PowerPoint 重开标签属性不同，原图角度 $($original.Orientation)、间距 $($original.Offset)、字号 $($original.Font.Size)；新图角度 $($added.Orientation)、间距 $($added.Offset)"
        }
        [pscustomobject]@{ saved=$report.saved; angle=$original.Orientation; offset=$original.Offset; addedAngle=$added.Orientation } | ConvertTo-Json -Compress
        return
    }
    if ($UpDownBars) {
        $group = $frame.Chart.ChartGroups(1)
        $added = $deck.Slides.Item(1).Shapes.Item(2).Chart.ChartGroups(1)
        if (-not $group.HasUpDownBars -or -not $added.HasUpDownBars -or
            $group.UpBars.Format.Fill.ForeColor.RGB -ne 0x55AA66 -or
            $group.DownBars.Format.Fill.ForeColor.RGB -ne 0x992233 -or
            $group.UpBars.Format.Line.ForeColor.RGB -ne 0x2156B0 -or
            $group.UpBars.Format.Line.Weight -ne 2 -or $group.UpBars.Format.Line.DashStyle -ne 4 -or
            $group.DownBars.Format.Line.Visible -ne 0 -or
            $added.DownBars.Format.Line.ForeColor.RGB -ne 0x674523 -or
            $added.DownBars.Format.Line.Weight -ne 3 -or
            $group.GapWidth -ne 80 -or $added.GapWidth -ne 110) {
            throw "PowerPoint 重开的涨跌柱属性不同，原图间距 $($group.GapWidth)，新图间距 $($added.GapWidth)"
        }
        [pscustomobject]@{ saved=$report.saved; gap=$group.GapWidth; addedGap=$added.GapWidth } | ConvertTo-Json -Compress
        return
    }
    if ($LineGuides) {
        $group = $frame.Chart.ChartGroups(1)
        $added = $deck.Slides.Item(1).Shapes.Item(2).Chart.ChartGroups(1)
        $area = $deck.Slides.Item(1).Shapes.Item(3).Chart.ChartGroups(1)
        if ($group.HasDropLines -or -not $group.HasHiLoLines -or
            $group.HiLoLines.Format.Line.ForeColor.RGB -ne 0x714F29 -or
            $group.HiLoLines.Format.Line.Weight -ne 2 -or $group.HiLoLines.Format.Line.DashStyle -ne 4 -or
            -not $added.HasDropLines -or -not $added.HasHiLoLines -or -not $area.HasDropLines -or
            $area.DropLines.Format.Line.ForeColor.RGB -ne 0x586B31 -or
            $area.DropLines.Format.Line.Weight -ne 3) {
            throw 'PowerPoint 重开的辅助线有缺失，或原有高低点连线颜色未保留'
        }
        [pscustomobject]@{ saved=$report.saved; importedHasHighLow=$group.HasHiLoLines; addedHasDrop=$added.HasDropLines } | ConvertTo-Json -Compress
        return
    }
    if ($ChartArea) {
        $area = $frame.Chart.ChartArea.Format
        if ($area.Fill.Pattern -ne 7 -or $area.Line.ForeColor.RGB -ne 0x554433 -or
            $plot.Format.Fill.ForeColor.RGB -ne 0xFFEEDD) {
            throw 'PowerPoint 重开的图表区图案、边框或绘图区原色不符'
        }
        $newArea = $deck.Slides.Item(1).Shapes.Item(2).Chart.ChartArea.Format
        if ($newArea.Line.ForeColor.RGB -ne 0x66 -or $newArea.Fill.ForeColor.RGB -ne 0xCCEEFF) {
            throw 'PowerPoint 重开的新图表边框或填充不符'
        }
        $image = Join-Path $directory 'PowerPoint图表区.png'
        $deck.Slides.Item(1).Export($image, 'PNG', 2*$deck.PageSetup.SlideWidth, 2*$deck.PageSetup.SlideHeight)
        Add-Type -AssemblyName System.Drawing
        $bitmap = [Drawing.Bitmap]::new($image)
        $top = [int](2 * $frame.Top)
        $left = [int](2 * $frame.Left)
        try {
            foreach ($offset in @(-3, 3)) {
                $found = $false
                for ($x = $left+39; $x -lt $left+68; $x++) {
                    $pixel = $bitmap.GetPixel($x, $top+$offset)
                    if ($pixel.R -eq 0x33 -and $pixel.G -eq 0x44 -and $pixel.B -eq 0x55) {
                        $found = $true
                        break
                    }
                }
                if (!$found) { throw 'PowerPoint 外边框未在图表边界两侧绘制' }
            }
        } finally { $bitmap.Dispose() }
        $reopened = Join-Path $directory 'PowerPoint重存.pptx'
        $deck.SaveCopyAs($reopened, 24)
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $zip = [IO.Compression.ZipFile]::OpenRead($reopened)
        try {
            $reader = [IO.StreamReader]::new($zip.GetEntry('ppt/charts/chart1.xml').Open())
            try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
            $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
            $ns.AddNamespace('c', 'http://schemas.openxmlformats.org/drawingml/2006/chart')
            $ns.AddNamespace('a', 'http://schemas.openxmlformats.org/drawingml/2006/main')
            $patternNode = $xml.SelectSingleNode('/c:chartSpace/c:spPr/a:pattFill', $ns)
            if ($patternNode.prst -ne 'pct50' -or
                $patternNode.SelectSingleNode('a:fgClr/a:srgbClr', $ns).val -ne '112233' -or
                $patternNode.SelectSingleNode('a:bgClr/a:srgbClr', $ns).val -ne 'AABBCC') {
                throw 'PowerPoint 重存的图表区图案颜色不符'
            }
            $line = $xml.SelectSingleNode('/c:chartSpace/c:spPr/a:ln', $ns)
            if ($line.w -ne '44450' -or $line.SelectSingleNode('a:prstDash', $ns).val -ne 'dash' -or
                $xml.SelectSingleNode('/c:chartSpace/c:roundedCorners', $ns).val -ne '1') {
                throw 'PowerPoint 重存的图表区线宽、线型或圆角不符'
            }
            $reader = [IO.StreamReader]::new($zip.GetEntry('ppt/charts/chart2.xml').Open())
            try { [xml]$newXml = $reader.ReadToEnd() } finally { $reader.Dispose() }
            $newLine = $newXml.SelectSingleNode('/c:chartSpace/c:spPr/a:ln', $ns)
            $newDash = $newLine.SelectSingleNode('a:prstDash', $ns)
            if ($newLine.w -ne '25400' -or ($newDash -and $newDash.val -ne 'solid')) {
                throw 'PowerPoint 重存的新图表边框宽度或线型不符'
            }
        } finally { $zip.Dispose() }
        [pscustomobject]@{ saved=$report.saved; pattern=$patternNode.prst } | ConvertTo-Json -Compress
        return
    }
    if ($Pattern) {
        $fill = $plot.Format.Fill
        if ($fill.Pattern -ne 7 -or $fill.ForeColor.RGB -ne 0x332211 -or
            $fill.BackColor.RGB -ne 0xCCBBAA -or $plot.Format.Line.ForeColor.RGB -ne 0x554433) {
            throw "PowerPoint 重开的图案、颜色或原边框不符，图案值 $($fill.Pattern)"
        }
        [pscustomobject]@{ saved=$report.saved; pattern=$fill.Pattern } | ConvertTo-Json -Compress
        return
    }
    if ($Gradient) {
        $fill = $plot.Format.Fill
        $stops = $fill.GradientStops
        if ($stops.Count -ne 2 -or $stops.Item(1).Color.RGB -ne 0x332211 -or
            $stops.Item(2).Color.RGB -ne 0xCCBBAA -or [Math]::Abs($fill.GradientAngle - 45) -gt 0.01) {
            throw "PowerPoint 重开的渐变不符，色标 $($stops.Count)，角度 $($fill.GradientAngle)"
        }
        [pscustomobject]@{ saved=$report.saved; stops=$stops.Count; angle=$fill.GradientAngle } | ConvertTo-Json -Compress
        return
    }
    $line = $plot.Format.Line
    if ($plot.Format.Fill.ForeColor.RGB -ne 0xC0E0EF -or $line.ForeColor.RGB -ne 0x554433 -or
        [Math]::Abs($line.Weight - 3.5) -gt 0.01 -or $line.DashStyle -ne 4) {
        throw "PowerPoint 重开的绘图区填充或描边不符，线宽 $($line.Weight)，线型 $($line.DashStyle)"
    }
    if (-not $Outer) {
        $newChart = $deck.Slides.Item(1).Shapes.Item(2).Chart
        $newPlot = $newChart.PlotArea
        if ($newPlot.Format.Fill.ForeColor.RGB -ne 0xC0E0EF -or
            $newChart.ChartArea.Format.Fill.ForeColor.RGB -ne 0xA0C0DD -or
            $newPlot.Format.Line.ForeColor.RGB -ne 0x000066 -or $newPlot.Format.Line.Weight -ne 2) {
            throw 'PowerPoint 重开的新图表填充或描边不符'
        }
    }
    $actual = if ($Outer) { @($plot.Left, $plot.Top, $plot.Width, $plot.Height) }
        else { @($plot.InsideLeft, $plot.InsideTop, $plot.InsideWidth, $plot.InsideHeight) }
    $tolerance = 4.1
    for ($i = 0; $i -lt 4; $i++) {
        $chartExtent = if ($i % 2 -eq 0) { $frame.Width } else { $frame.Height }
        $expected = $chartExtent * $report.bounds[$i]
        if ([Math]::Abs($expected - $actual[$i]) -gt $tolerance) {
            throw "PowerPoint 绘图区 $i 超出误差，预计 $expected，读回 $($actual[$i])"
        }
    }
    [pscustomobject]@{ saved=$report.saved; plotPoints=$actual } | ConvertTo-Json -Compress
} finally { $deck.Close() }
