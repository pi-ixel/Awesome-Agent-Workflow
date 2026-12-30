param([Parameter(Mandatory)][string]$OutputDirectory, [string]$Fixture, [switch]$DateRange, [switch]$DateBaseUnit, [switch]$DateSpacing, [switch]$DateAutoSpacing)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '图表类别日期.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
if (@($DateRange, $DateBaseUnit, $DateSpacing, $DateAutoSpacing).Where({ $_.IsPresent }).Count -gt 1) {
    throw '请选择一种日期轴验收模式'
}
$dateOnly = $DateBaseUnit -or $DateRange -or $DateSpacing -or $DateAutoSpacing
if ($Fixture) {
    Copy-Item -LiteralPath $Fixture -Destination $source
} else {
    $deck = $app.Presentations.Add(-1)
    try {
        $slide = $deck.Slides.Add(1, 12)
        $chart = $slide.Shapes.AddChart(65, 65, 55, 635, 396).Chart
        $chart.ChartData.Activate()
        $workbook = $chart.ChartData.Workbook
        try {
            $sheet = $workbook.Worksheets.Item(1)
            foreach ($row in 2..5) { $sheet.Range("A$row").Value2 = [double](37259 + $row) }
            $sheet.Range('A2:A5').NumberFormat = 'm/d/yyyy'
            $axis = $chart.Axes(1)
            $axis.CategoryType = 3
            $axis.TickLabels.NumberFormat = 'yyyy-mm-dd'
        } finally { $workbook.Close($true) }
        if (!$dateOnly) {
            $null = $slide.Duplicate()
            foreach ($type in @(-4151, 51)) {
                $slide = $deck.Slides.Add($deck.Slides.Count + 1, 12)
                $null = $slide.Shapes.AddChart($type, 65, 55, 635, 396)
            }
        }
        $deck.SaveAs($source, 24)
    } finally { $deck.Close() }
}

$package = [IO.Compression.ZipFile]::Open($source, 'Update')
try {
    $chartCount = if ($dateOnly) { 1 } else { 2 }
    foreach ($index in 1..$chartCount) {
        $name = "ppt/charts/chart$index.xml"
        $entry = $package.GetEntry($name)
        $reader = [IO.StreamReader]::new($entry.Open())
        try { $xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $linked = [regex]::Replace($xml, '(<c:dateAx\b.*?<c:numFmt\s+)formatCode="[^"]+"\s+sourceLinked="0"', '${1}formatCode="m/d/yyyy" sourceLinked="1"')
        if ($linked -eq $xml -and $xml -notmatch '<c:dateAx\b.*?<c:numFmt\s+formatCode="m/d/yyyy"\s+sourceLinked="1"') {
            throw "图表 $index 缺少日期轴格式"
        }
        $entry.Delete()
        $writer = [IO.StreamWriter]::new($package.CreateEntry($name).Open())
        try { $writer.Write($linked) } finally { $writer.Dispose() }
    }
    # PowerPoint materializes the explicit axis format as a custom workbook style.
    # Restore the built-in short date style before testing a source-linked axis.
    $workbookNames = @('Microsoft_Excel_Worksheet.xlsx')
    if (!$dateOnly) { $workbookNames += 'Microsoft_Excel_Worksheet1.xlsx' }
    foreach ($name in $workbookNames) {
        $path = "ppt/embeddings/$name"
        $entry = $package.GetEntry($path)
        $bytes = [IO.MemoryStream]::new()
        $stream = $entry.Open()
        try { $stream.CopyTo($bytes) } finally { $stream.Dispose() }
        $bytes.Position = 0
        $workbookPackage = [IO.Compression.ZipArchive]::new($bytes, 'Update', $true)
        try {
            $styles = $workbookPackage.GetEntry('xl/styles.xml')
            $reader = [IO.StreamReader]::new($styles.Open())
            try { [xml]$xml = $reader.ReadToEnd() } finally { $reader.Dispose() }
            $formats = @($xml.SelectNodes('//*[local-name()="numFmt"]') | Where-Object { $_.formatCode -eq 'm/d/yyyy' })
            foreach ($format in $formats) {
                foreach ($xf in $xml.SelectNodes('//*[local-name()="xf"]')) {
                    if ($xf.numFmtId -eq $format.numFmtId) { $xf.SetAttribute('numFmtId', '14') }
                }
                $null = $format.ParentNode.RemoveChild($format)
            }
            foreach ($formatsNode in $xml.SelectNodes('//*[local-name()="numFmts"]')) {
                $formatsNode.SetAttribute('count', [string]$formatsNode.ChildNodes.Count)
            }
            $styles.Delete()
            $stream = $workbookPackage.CreateEntry('xl/styles.xml').Open()
            try { $xml.Save($stream) } finally { $stream.Dispose() }
        } finally { $workbookPackage.Dispose() }
        $entry.Delete()
        $stream = $package.CreateEntry($path).Open()
        try { $bytes.WriteTo($stream) } finally { $stream.Dispose(); $bytes.Dispose() }
    }
} finally { $package.Dispose() }

function Export-CategoryLabels([string]$File, [string]$Name, [switch]$KeepAxisOrder, [string]$AxisPattern = 'default', [switch]$MeasureAxis) {
    $pdf = Join-Path $dir "$Name.pdf"
    $deck = $app.Presentations.Open($File, -1, 0, 0)
    try { $deck.SaveAs($pdf, 32) } finally { $deck.Close() }
    $program = @'
import json, re, sys
import pypdfium2
pdf = pypdfium2.PdfDocument(sys.argv[1])
pattern = r'(?<!\d)(?:2002[/.-]\d{1,2}[/.-]\d{1,2}|\d{1,2}[/.-]\d{1,2}[/.-]2002)(?!\d)'
def labels(index):
    text = pdf[index].get_textpage().get_text_range()
    rule = sys.argv[3] if index == 0 and sys.argv[3] != 'default' else pattern
    matches = list(dict.fromkeys(re.findall(rule, text)))
    return matches if index == 0 and sys.argv[2] == 'True' else sorted(matches)
axis = labels(0)
result = {"axis": axis, "radar": labels(2) if len(pdf) > 2 else []}
if sys.argv[4] == 'True':
    textpage = pdf[0].get_textpage()
    centers = []
    for label in axis:
        start, length = textpage.search(label).get_next()
        boxes = [textpage.get_charbox(index) for index in range(start, start + length)]
        centers.append((min(box[0] for box in boxes) + max(box[2] for box in boxes)) / 2)
    result["centers"] = centers
print(json.dumps(result))
'@
    $labels = $program | python - $pdf ([string][bool]$KeepAxisOrder) $AxisPattern ([string][bool]$MeasureAxis)
    if ($LASTEXITCODE) { throw '无法读取 PowerPoint 导出的类别标签' }
    return $labels
}

if (!$dateOnly) {
    $native = Export-CategoryLabels $source 'PowerPoint 原始类别'
    $initial = $native | ConvertFrom-Json
    if ($initial.axis.Count -ne 4 -or $initial.radar.Count -ne 5) { throw "PowerPoint 原始日期数量不符：$native" }
    $native | Set-Content (Join-Path $dir 'category-labels.json') -Encoding utf8NoBOM
    $hash = (Get-FileHash -LiteralPath $source).Hash
    $result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge chart-category-format
    if ($LASTEXITCODE) { throw '画布类别日期验收失败' }
    if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '验收原件发生变化' }
    $result = $result | ConvertFrom-Json
    $reopened = Export-CategoryLabels $result.saved 'PowerPoint 保存后类别'
    $rendered = $reopened | ConvertFrom-Json
    if (($rendered.axis -join ',') -ne ($result.edited -join ',') -or
        ($rendered.radar -join ',') -ne ($initial.radar -join ',')) {
        throw "PowerPoint 重开的类别格式不一致：$reopened"
    }

    $before = [IO.Compression.ZipFile]::OpenRead($source)
    $after = [IO.Compression.ZipFile]::OpenRead($result.saved)
    try {
        foreach ($entry in $before.Entries) {
            if ($entry.FullName -notmatch '^ppt/embeddings/') { continue }
            $readback = $after.GetEntry($entry.FullName)
            if (!$readback -or $entry.Crc32 -ne $readback.Crc32 -or $entry.Length -ne $readback.Length) {
                throw "修改了类别数据工作簿 $($entry.FullName)"
            }
        }
    } finally { $before.Dispose(); $after.Dispose() }
}

$program = @'
import html, io, re, sys, zipfile

dates = [int(value) for value in sys.argv[3].split(',')]
base_unit, major_unit, step, label = sys.argv[4:8]
width = int(sys.argv[8]) if len(sys.argv) > 8 else None
with zipfile.ZipFile(sys.argv[1]) as source, zipfile.ZipFile(sys.argv[2], 'w', zipfile.ZIP_DEFLATED) as target:
    for name in source.namelist():
        data = source.read(name)
        if name == 'ppt/charts/chart1.xml':
            def update_category(match):
                serials = iter(dates)
                result, count = re.subn(r'<c:v>3726[1-4]</c:v>', lambda _: f'<c:v>{next(serials)}</c:v>', match[0])
                assert count == len(dates)
                return result
            xml = re.sub(r'<c:cat>.*?</c:cat>', update_category, data.decode())
            base = '<c:baseTimeUnit val="days"/>'
            assert xml.count(base) == 1
            major = '' if width else f'<c:majorUnit val="{step}"/><c:majorTimeUnit val="{major_unit}"/>'
            xml = xml.replace(base, f'<c:baseTimeUnit val="{base_unit}"/>{major}')
            if label != 'source':
                xml = xml.replace('formatCode="m/d/yyyy" sourceLinked="1"', f'formatCode="{html.escape(label, quote=True)}" sourceLinked="0"', 1)
                axis = re.search(r'<c:dateAx>.*?</c:dateAx>', xml)[0]
                xml = xml.replace(axis, axis.replace('<c:tickLblPos val="nextTo"/>', '<c:tickLblPos val="low"/>'))
            data = xml.encode()
        if width and name == 'ppt/slides/slide1.xml':
            frame_width = r'(<p:graphicFrame>.*?<p:xfrm>.*?<a:ext cx=")\d+'
            xml, count = re.subn(frame_width, lambda match: match[1] + str(width * 12700), data.decode())
            assert count == 1
            data = xml.encode()
        if name == 'ppt/embeddings/Microsoft_Excel_Worksheet.xlsx':
            output = io.BytesIO()
            with zipfile.ZipFile(io.BytesIO(data)) as old, zipfile.ZipFile(output, 'w', zipfile.ZIP_DEFLATED) as new:
                for part in old.namelist():
                    cell_data = old.read(part)
                    if part == 'xl/worksheets/sheet1.xml':
                        def update_cell(match):
                            return match[1] + str(dates[int(match[2]) - 2]) + '</v>'
                        xml, count = re.subn(r'(<c r="A([2-5])"[^>]*><v>)3726[1-4]</v>', update_cell, cell_data.decode())
                        assert count == len(dates)
                        cell_data = xml.encode()
                    new.writestr(part, cell_data)
            data = output.getvalue()
        target.writestr(name, data)
'@
$scenarios = @(
    @{ Base='days'; Major='days'; Step=2; Label='source'; Pattern='default'; Dates=@(37261,37263,37267,37269); Points=@(0,2,6,8); Ticks=@(0,2,4,6,8) },
    @{ Base='months'; Major='months'; Step=1; Label='"M"m'; Pattern='M\d+'; Dates=@(36556,36566,36644,36692); Points=@(0,1,3,5); Ticks=@(0,1,2,3,4,5) },
    @{ Base='years'; Major='years'; Step=1; Label='yyyy'; Pattern='(?<!\d)(?:1999|200[0-3])(?!\d)'; Dates=@(36250,36585,37557,37787); Points=@(0,1,3,4); Ticks=@(0,1,2,3,4) },
    @{ Base='days'; Major='months'; Step=1; Label='m/d'; Pattern='(?<!\d)\d{1,2}/\d{1,2}(?!\d)'; Dates=@(36556,36566,36644,36692); Points=@(0,10,88,136); Ticks=@(0,29,60,90,121) },
    @{ Base='days'; Major='years'; Step=1; Label='yy/m/d'; Pattern='(?<!\d)\d{2}/\d{1,2}/\d{1,2}(?!\d)'; Dates=@(36250,36585,37557,37787); Points=@(0,335,1307,1537); Ticks=@(0,366,731,1096,1461) }
)
if ($DateAutoSpacing) {
    $seed = $scenarios[0]
    $scenarios = foreach ($width in 300,450,635) {
        $scenario = $seed.Clone()
        $scenario.Width = $width
        $scenario.Label = 'yyyy-mm-dd'
        $scenario
    }
}
$spacing = foreach ($scenario in $scenarios) {
    $name = "$($scenario.Base)-$($scenario.Major)"
    if ($DateAutoSpacing) { $name += "-$($scenario.Width)" }
    if ($DateBaseUnit -and $name -ne 'days-months') { continue }
    $spaced = Join-Path $dir "$name.pptx"
    $fixtureWidth = if ($DateAutoSpacing) { @($scenario.Width) } else { @() }
    $program | python - $source $spaced ($scenario.Dates -join ',') $scenario.Base $scenario.Major $scenario.Step $scenario.Label @fixtureWidth
    if ($LASTEXITCODE) { throw "无法生成日期轴样本 $name" }
    $nativeSpacing = if ($DateAutoSpacing) {
        $deck = $app.Presentations.Open($spaced, -1, 0, 0)
        try {
            $shape = $deck.Slides.Item(1).Shapes.Item(1)
            $axis = $shape.Chart.Axes(1)
            $step = [int]$axis.MajorUnit
            if (!$axis.MajorUnitIsAuto -or $axis.MajorUnitScale -ne 0 -or $step -lt 1 -or
                $axis.MinimumScale -ne 37261 -or $axis.MaximumScale -ne 37269) {
                throw "PowerPoint 自动日期范围或刻度单位异常 $name"
            }
            $scenario.Ticks = @(0..8 | Where-Object { $_ % $step -eq 0 })
            $deck.Slides.Item(1).Export((Join-Path $dir "PowerPoint-$name.png"), 'PNG', 960, 540)
            @{axis=@($scenario.Ticks | ForEach-Object { ([DateTime]::FromOADate(37261 + $_)).ToString('yyyy-MM-dd') })}
        } finally { $deck.Close() }
    }
    if ($DateBaseUnit) {
        $hash = (Get-FileHash -LiteralPath $spaced).Hash
        $unitRun = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $spaced $dir $edge chart-date-base-unit
        if ($LASTEXITCODE) { throw '日期轴基础单位验收失败' }
        if ((Get-FileHash -LiteralPath $spaced).Hash -ne $hash) { throw '日期轴验收原件改变' }
        $report = $unitRun | ConvertFrom-Json
        $file = $app.Presentations.Open($report.saved, -1, 0, 0)
        try {
            $axis = $file.Slides.Item(1).Shapes.Item(1).Chart.Axes(1)
            if ($axis.BaseUnit -ne 1 -or $axis.MajorUnitScale -ne 1 -or $axis.MajorUnit -ne 2 -or
                $axis.MinorUnitScale -ne 1 -or $axis.MinorUnit -ne 1 -or $axis.MinorTickMark -ne 4) {
                throw 'PowerPoint 重开的日期基础单位或主刻度不符'
            }
            if (!$axis.HasMajorGridlines -or !$axis.HasMinorGridlines) {
                throw 'PowerPoint 重开后未保留日期主次网格线'
            }
            $minorLine = $axis.MinorGridlines.Format.Line
            if ($minorLine.ForeColor.RGB -ne 0x99724A -or $minorLine.Weight -ne 1.5 -or $minorLine.DashStyle -ne 4) {
                throw 'PowerPoint 重开的日期次网格线颜色、线宽或线型不符'
            }
        } finally { $file.Close() }
        $reopened = Export-CategoryLabels $report.saved 'PowerPoint 按月布点' -KeepAxisOrder -AxisPattern 'M\d+' | ConvertFrom-Json
        if (($reopened.axis -join ',') -ne ($report.labels -join ',')) {
            throw "PowerPoint 重开的按月刻度不符：$($reopened.axis -join ',')"
        }
        $before = [IO.Compression.ZipFile]::OpenRead($spaced)
        $after = [IO.Compression.ZipFile]::OpenRead($report.saved)
        try {
            foreach ($entry in $before.Entries.Where({ $_.FullName -match '^ppt/embeddings/' })) {
                if ($entry.Crc32 -ne $after.GetEntry($entry.FullName).Crc32) { throw '工作簿发生变化' }
            }
        } finally { $before.Dispose(); $after.Dispose() }
        $report | Add-Member -NotePropertyName PowerPointReopened -NotePropertyValue $reopened
        $report
        break
    }
    if ($DateRange) {
        $hash = (Get-FileHash -LiteralPath $spaced).Hash
        $rangeRun = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $spaced $dir $edge chart-date-range
        if ($LASTEXITCODE) { throw '日期轴范围验收失败' }
        if ((Get-FileHash -LiteralPath $spaced).Hash -ne $hash) { throw '日期轴验收原件改变' }
        $report = $rangeRun | ConvertFrom-Json
        $file = $app.Presentations.Open($report.saved, -1, 0, 0)
        try {
            $axis = $file.Slides.Item(1).Shapes.Item(1).Chart.Axes(1)
            if ($axis.MinimumScale -ne 37263 -or $axis.MaximumScale -ne 37267 -or $axis.MajorUnit -ne 1 -or
                $axis.MajorUnitScale -ne 0) {
                throw "PowerPoint 重开的日期轴不同：$($axis.MinimumScale)–$($axis.MaximumScale), $($axis.MajorUnit), $($axis.MajorUnitScale)"
            }
        } finally { $file.Close() }
        $reopened = Export-CategoryLabels $report.saved 'PowerPoint 手动日期范围' -KeepAxisOrder -MeasureAxis | ConvertFrom-Json
        if (($reopened.axis -join ',') -cne ($report.labels -join ',')) {
            throw "PowerPoint 与画布的手动日期范围刻度不一致：$($reopened.axis -join ',')"
        }
        $centers = $reopened.centers
        $interval = ($centers[-1] - $centers[0]) / ($centers.Count - 1)
        if ($interval -le 0) { throw 'PowerPoint 日期刻度方向异常' }
        $maxDrift = 0.0
        for ($index = 0; $index -lt $centers.Count; $index++) {
            $maxDrift = [Math]::Max($maxDrift, [Math]::Abs($centers[$index] - $centers[0] - $index * $interval))
        }
        if ($maxDrift -gt 1.0) { throw "PowerPoint 日期刻度不等距，最大偏差 $maxDrift pt" }
        $before = [IO.Compression.ZipFile]::OpenRead($spaced)
        $after = [IO.Compression.ZipFile]::OpenRead($report.saved)
        try {
            foreach ($entry in $before.Entries.Where({ $_.FullName -match '^ppt/embeddings/' })) {
                $savedEntry = $after.GetEntry($entry.FullName)
                if (!$savedEntry -or $entry.Crc32 -ne $savedEntry.Crc32 -or $entry.Length -ne $savedEntry.Length) {
                    throw "修改日期范围时改写了工作簿 $($entry.FullName)"
                }
            }
        } finally { $before.Dispose(); $after.Dispose() }
        $report | Add-Member -NotePropertyName maxNativeTickDriftPt -NotePropertyValue $maxDrift
        $report
        break
    }
    if (!$DateAutoSpacing) {
        $nativeSpacing = Export-CategoryLabels $spaced "PowerPoint $name" -KeepAxisOrder -AxisPattern $scenario.Pattern | ConvertFrom-Json
    }
    if ($nativeSpacing.axis.Count -ne $scenario.Ticks.Count) { throw "PowerPoint 日期轴刻度数量异常 $name $($nativeSpacing.axis -join ',')" }
    @{expected=$nativeSpacing.axis;pointOffsets=$scenario.Points;tickOffsets=$scenario.Ticks;autoSpacing=[bool]$DateAutoSpacing} | ConvertTo-Json -Compress | Set-Content (Join-Path $dir 'date-spacing-labels.json') -Encoding utf8NoBOM
    $run = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $spaced $dir $edge chart-date-spacing
    if ($LASTEXITCODE) { throw "画布日期间距验收失败 $name" }
    $run | ConvertFrom-Json
}
if ($dateOnly) {
    $spacing | ConvertTo-Json -Compress -Depth 8
    return
}
@{ Saved=$result.saved; Initial=$initial; PowerPointReopened=$rendered; Spacing=$spacing } | ConvertTo-Json -Compress -Depth 8
