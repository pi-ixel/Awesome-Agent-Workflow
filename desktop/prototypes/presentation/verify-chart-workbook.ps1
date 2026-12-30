param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '原生工作簿图表.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(-1)
try {
    $slide = $deck.Slides.Add(1,12)
    $frame = $slide.Shapes.AddChart(51,64,54,620,380)
    $frame.Chart.HasTitle = -1
    $frame.Chart.ChartTitle.Text = '交付进展'
    $deck.SaveAs($source,24)
    $slide.Export((Join-Path $dir 'reference-1.png'),'PNG',960,540)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $source).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-workbook'
if ($LASTEXITCODE) { throw '工作簿图表画布验收失败' }
$report = $report | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $source).Hash -ne $hash) { throw '样本原件被修改' }

$reopened = $app.Presentations.Open($report.saved,-1,0,0)
try {
    $savedChart = $reopened.Slides.Item(1).Shapes.Item(1).Chart
    $chartSeries = $savedChart.SeriesCollection()
    if ($chartSeries.Count -ne $report.data.series.Count) { throw 'PowerPoint 重开的系列数不一致' }
    for ($index = 1; $index -le $chartSeries.Count; $index++) {
        $actual = $chartSeries.Item($index)
        $expected = $report.data.series[$index - 1]
        if ($actual.Name -cne $expected.name -or
            ($actual.Values -join ',') -cne ($expected.values -join ',') -or
            ($actual.XValues -join '|') -cne ($report.data.categories -join '|')) {
            throw "PowerPoint 重开的第 $index 个系列不一致"
        }
    }
} finally { $reopened.Close() }

Add-Type -AssemblyName System.IO.Compression.FileSystem
function Read-ChartPackage([string]$Presentation, [string]$Workbook) {
    $zip = [IO.Compression.ZipFile]::OpenRead($Presentation)
    try {
        $embedded = $zip.Entries | Where-Object { $_.FullName -like 'ppt/embeddings/*.xlsx' }
        if (@($embedded).Count -ne 1) { throw '没有找到唯一的内嵌 XLSX' }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($embedded, $Workbook)
        $chart = $zip.Entries | Where-Object { $_.FullName -match '^ppt/charts/chart\d+\.xml$' }
        $read = [IO.StreamReader]::new($chart.Open())
        try { [xml]$markup = $read.ReadToEnd() } finally { $read.Dispose() }
        $markup.SelectNodes("//*[local-name()='f']") | ForEach-Object InnerText
    } finally { $zip.Dispose() }
}
$originalBook = Join-Path $dir '原始内嵌工作簿.xlsx'
$editedBook = Join-Path $dir '保存后的内嵌工作簿.xlsx'
$originalReferences = Read-ChartPackage $source $originalBook
$editedReferences = Read-ChartPackage $report.saved $editedBook
if (($originalReferences -join '|') -cne ($editedReferences -join '|')) { throw '图表数据范围引用发生变化' }

$excel = New-Object -ComObject Excel.Application
$excel.DisplayAlerts = $false
try {
    $book = $excel.Workbooks.Open($editedBook,0,$true)
    try {
        $sheet = $book.Worksheets.Item(1)
        $table = $sheet.ListObjects.Item(1)
        for ($index = 0; $index -lt $report.data.categories.Count; $index++) {
            if ($sheet.Cells.Item($index + 2,1).Value2 -cne $report.data.categories[$index]) {
                throw "工作簿第 $($index + 2) 行的类别不一致"
            }
        }
        for ($index = 0; $index -lt $report.data.series.Count; $index++) {
            $series = $report.data.series[$index]
            $column = $index + 2
            if ($sheet.Cells.Item(1,$column).Value2 -cne $series.name -or
                $table.ListColumns.Item($column).Name -cne $series.name) {
                throw "工作簿第 $column 列的单元格标题或表格标题不一致"
            }
            for ($point = 0; $point -lt $series.values.Count; $point++) {
                if ($sheet.Cells.Item($point + 2,$column).Value2 -ne $series.values[$point]) {
                    throw "工作簿第 $column 列的第 $($point + 2) 行数值不一致"
                }
            }
        }
    } finally { $book.Close($false) }
} finally { $excel.Quit() }

$untouched = [IO.Compression.ZipFile]::OpenRead($originalBook)
$updated = [IO.Compression.ZipFile]::OpenRead($editedBook)
try {
    foreach ($entry in $untouched.Entries) {
        $path = $entry.FullName
        if ($path -in 'xl/worksheets/sheet1.xml','xl/sharedStrings.xml','xl/tables/table1.xml') { continue }
        $after = $updated.GetEntry($path)
        if (!$after -or $entry.Crc32 -ne $after.Crc32 -or $entry.Length -ne $after.Length) {
            throw "与图表编辑无关的工作簿部件发生变化：$path"
        }
    }
} finally {
    $updated.Dispose()
    $untouched.Dispose()
}
[pscustomobject]@{Saved=$report.saved; Canvas=$report.canvas; Workbook=$editedBook; Data=$report.data} | ConvertTo-Json -Depth 8 -Compress
