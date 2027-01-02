param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$ImplicitCategories)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source = Join-Path $dir '空值图表.pptx'
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$exe = if ($env:AAW_SLIDES_EXE) { $env:AAW_SLIDES_EXE } else { Join-Path $PSScriptRoot 'target/release/aaw-slides.exe' }
& $exe create $source | Out-Null
if ($LASTEXITCODE) { throw '创建空白文稿失败' }
$author = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'chart-empty-author'
if ($LASTEXITCODE) { throw '新建带空值的图表失败' }
$author = $author | ConvertFrom-Json
Add-Type -AssemblyName System.IO.Compression.FileSystem
$mode = 'chart-empty-edit'
if ($ImplicitCategories) {
    $mode = 'chart-implicit-categories'
    $native = Join-Path $dir '类别自动编号.pptx'
    Copy-Item -LiteralPath $author.saved -Destination $native
    $author.saved = $native
    $zip = [IO.Compression.ZipFile]::Open($native, [IO.Compression.ZipArchiveMode]::Update)
    try {
        $entry = $zip.Entries | Where-Object FullName -Like 'ppt/charts/chart*.xml'
        $part = $entry.FullName
        $reader = [IO.StreamReader]::new($entry.Open())
        try { $xml = [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
        foreach ($category in $xml.SelectNodes("//*[local-name()='ser']/*[local-name()='cat']")) {
            [void]$category.ParentNode.RemoveChild($category)
        }
        $entry.Delete()
        $stream = $zip.CreateEntry($part).Open()
        try { $xml.Save($stream) } finally { $stream.Dispose() }
    } finally { $zip.Dispose() }
}
$hash = (Get-FileHash -LiteralPath $author.saved).Hash
$edited = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $author.saved $dir $edge $mode
if ($LASTEXITCODE) { throw '编辑图表空值失败' }
$edited = $edited | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $author.saved).Hash -ne $hash) { throw '首次保存的样本被修改' }

function Assert-Chart($Path, $Expected, $Image) {
    $deck = $app.Presentations.Open($Path,-1,0,0)
    try {
        $slide = $deck.Slides.Item(1)
        if ($Image) { $slide.Export($Image,'PNG',960,540) }
        $chart = $slide.Shapes.Item(1).Chart
        if ($chart.SeriesCollection().Count -ne 2) { throw '图表系列数量改变' }
        for ($series=0; $series -lt $Expected.Count; $series++) {
            $actual = @($chart.SeriesCollection($series+1).Values)
            $values = $Expected[$series]
            if ($actual.Count -ne $values.Count) { throw 'PowerPoint 重开的类别数量改变' }
            for ($point=0; $point -lt $values.Count; $point++) {
                if (($null -eq $actual[$point]) -xor ($null -eq $values[$point])) {
                    throw "PowerPoint 重开的空值与数值位置不符，系列 $series 类别 $point"
                }
                if ($actual[$point] -ne $values[$point]) {
                    throw "PowerPoint 重开的系列 $series 类别 $point 数值不符"
                }
            }
        }
    } finally { $deck.Close() }
}
$app = New-Object -ComObject PowerPoint.Application
$image = Join-Path (Split-Path -Parent $edited.saved) 'PowerPoint 图表空值.png'
Assert-Chart $author.saved @(@(4,$null,5),@(3,0,7))
Assert-Chart $edited.saved @(@($null,8,5),@(3,0,$null)) $image

function Read-DataPart([string]$Path) {
    $zip = [IO.Compression.ZipFile]::OpenRead($Path)
    try {
        $chartPart = $zip.Entries | Where-Object FullName -Like 'ppt/charts/chart*.xml'
        $reader = [IO.StreamReader]::new($chartPart.Open())
        try { $chart = [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
        $book = $zip.Entries | Where-Object FullName -Like 'ppt/embeddings/*.xlsx'
        $workbook = [IO.Compression.ZipArchive]::new($book.Open())
        try {
            $reader = [IO.StreamReader]::new($workbook.GetEntry('xl/worksheets/sheet1.xml').Open())
            try { $sheet = [xml]$reader.ReadToEnd() } finally { $reader.Dispose() }
        } finally { $workbook.Dispose() }
        [pscustomobject]@{ Chart=$chart; Sheet=$sheet }
    } finally { $zip.Dispose() }
}
$before = Read-DataPart $author.saved
$after = Read-DataPart $edited.saved
if ($ImplicitCategories -and $after.Chart.SelectSingleNode("//*[local-name()='ser']/*[local-name()='cat']")) {
    throw '保存时插入了原件没有的类别来源'
}
$table = $after.Sheet
if ($before.Sheet.SelectSingleNode("//*[local-name()='c' and @r='B3']") -or
    $table.SelectSingleNode("//*[local-name()='c' and (@r='B2' or @r='C4')]/*[local-name()='v']")) {
    throw '空值被写成了工作表数值'
}
foreach ($pair in @(@('B3','8'),@('C3','0'),@('B4','5'),@('C2','3'))) {
    $cell = $table.SelectSingleNode("//*[local-name()='c' and @r='$($pair[0])']/*[local-name()='v']")
    if ($cell.InnerText -cne $pair[1]) { throw "工作簿缓存不一致：$($pair[0])" }
}
$caches = $after.Chart.SelectNodes("//*[local-name()='numCache']")
if ($caches.Count -ne 2 -or ($caches[0].SelectNodes("*[local-name()='pt']/@idx").Value -join ',') -ne '1,2' -or
    ($caches[1].SelectNodes("*[local-name()='pt']/@idx").Value -join ',') -ne '0,1' -or
    @($caches | Where-Object { $_.SelectSingleNode("*[local-name()='ptCount']/@val").Value -ne '3' }).Count -gt 0) {
    throw 'PPTX 数值缓存的空点索引或类别总数不正确'
}
$xlsx = Join-Path $dir '图表工作簿.xlsx'
$zip = [IO.Compression.ZipFile]::OpenRead($edited.saved)
try {
    $book = $zip.Entries | Where-Object FullName -Like 'ppt/embeddings/*.xlsx'
    [IO.Compression.ZipFileExtensions]::ExtractToFile($book,$xlsx)
} finally { $zip.Dispose() }
$excel = New-Object -ComObject Excel.Application
$excel.DisplayAlerts = $false
try {
    $book = $excel.Workbooks.Open($xlsx,0,$true)
    try {
        $sheet = $book.Worksheets.Item(1)
        if ($null -ne $sheet.Range('B2').Value2 -or $null -ne $sheet.Range('C4').Value2 -or
            $sheet.Range('B3').Value2 -ne 8 -or $sheet.Range('C3').Value2 -ne 0) {
            throw 'Excel 重开的空格、数值或零与图表不同'
        }
    } finally { $book.Close($false) }
} finally { $excel.Quit() }
[pscustomobject]@{ Created=$author.saved; Saved=$edited.saved; Canvas=$edited.canvas; PowerPoint=$image; Workbook=$xlsx } | ConvertTo-Json -Compress
