param([Parameter(Mandatory)][string]$OutputDirectory, [string]$StyleSample)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory -ErrorAction Stop).FullName
$modern=Join-Path $dir '交付表格.pptx'
$app=New-Object -ComObject PowerPoint.Application
# Generate with AAW_TABLE_STYLE_SAMPLE set when running the Rust style gallery test.
if ($StyleSample) {
    $styles = $app.Presentations.Open((Resolve-Path $StyleSample).Path,-1,0,0)
    try {
        $gallery=$styles.Slides.Item(1).Shapes
        if ($gallery.Count -ne 74) { throw '表格样式数量不匹配' }
        # Keep the same theme when comparing against ApplyStyle.
        $referenceTable=$styles.Slides.Add(2,12).Shapes.AddTable(3,3).Table
        foreach ($shape in $gallery) {
            $table=$shape.Table
            $referenceTable.ApplyStyle($table.Style.Id,$true)
            if ($referenceTable.Style.Name -ne $shape.Name -or $table.Style.Id -ne $referenceTable.Style.Id) {
                throw "样式编号或名称不匹配 $($shape.Name)"
            }
            $referenceTable.FirstRow=$table.FirstRow
            $referenceTable.HorizBanding=$table.HorizBanding
            foreach ($row in 1,2,3) {
                $cell=$table.Cell($row,2)
                $native=$referenceTable.Cell($row,2)
                if ($cell.Shape.Fill.ForeColor.RGB -ne $native.Shape.Fill.ForeColor.RGB -or
                    $cell.Borders.Item(1).Weight -ne $native.Borders.Item(1).Weight) {
                    throw "样式 $($shape.Name) 第 $row 行填充或边框不匹配"
                }
            }
        }
        '74 个表格样式已通过 PowerPoint 对照'
    } finally { $styles.Close() }
}
$deck=$app.Presentations.Add(0)
try {
    $page=$deck.Slides.Add(1,12)
    $frame=$page.Shapes.AddTable(3,3,72,72,480,180)
    $frame.Name='交付表格'
    $table=$frame.Table
    $table.Columns.Item(1).Width=120
    $table.Columns.Item(2).Width=160
    $table.Columns.Item(3).Width=200
    $table.Cell(1,1).Merge($table.Cell(1,2))
    foreach($rc in @(@(1,1,'交付汇总'),@(1,3,'负责人'),@(2,1,'调研'),@(2,2,'待验收'),@(3,1,'开发'))) {
        $cell=$table.Cell([int]$rc[0],[int]$rc[1])
        $cell.Shape.TextFrame.TextRange.Text=$rc[2]
        $cell.Shape.TextFrame.TextRange.Font.Size=18
        $cell.Shape.Fill.ForeColor.RGB=0xECE8DD
        $cell.Shape.TextFrame.TextRange.Font.Color.RGB=0x302010
    }
    $page.Shapes.AddTextbox(1,72,16,300,48).TextFrame.TextRange.Text = '同页标题'
    $deck.SaveAs($modern,24)
} finally { $deck.Close() }
$original=$modern
$hash=(Get-FileHash -LiteralPath $original).Hash
$reference=$app.Presentations.Open($original,-1,0,0)
try {
    $reference.Slides.Item(1).Export((Join-Path $dir 'reference-1.png'),'PNG',[int]$reference.PageSetup.SlideWidth,[int]$reference.PageSetup.SlideHeight)
} finally { $reference.Close() }
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$interaction = node (Join-Path $PSScriptRoot 'verify-desktop-editor.cjs') $original $edge --table-interaction
if ($LASTEXITCODE) { throw '表格画布交互验证失败' }
$deck = $app.Presentations.Open(($interaction | ConvertFrom-Json).sample, -1, 0, 0)
try {
    $table = $deck.Slides.Item(1).Shapes.Item('交付表格').Table
    if ($table.Rows.Count -ne 4 -or $table.Cell(4,3).Shape.TextFrame.TextRange.Text -ne 'CLI确认') { throw 'CLI 写回失败' }
    if ($table.Cell(3,2).Shape.TextFrame.TextRange.Font.Bold -ne -1) { throw '粘贴格式丢失' }
    if ($table.Cell(1,1).Shape.TextFrame.TextRange.Text -ne '交付汇总') { throw '合并标题损坏' }
} finally { $deck.Close() }
$run=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $original $dir $edge table
if ($LASTEXITCODE) { throw '浏览器表格验证失败' }
$result=$run|ConvertFrom-Json
$saved=Join-Path $result.work (Split-Path -Leaf $original)
if ((Get-FileHash -LiteralPath $original).Hash -ne $hash) { throw '样本原件发生变化' }
$deck=$app.Presentations.Open($saved,-1,0,0)
try {
    $table=$deck.Slides.Item(1).Shapes.Item('交付表格').Table
    if ($table.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '已验收 & 复核') {throw '目标内容不匹配'}
    if ($table.Cell(3,3).Shape.TextFrame.TextRange.Text -ne '补录') {throw '空白格写入失败'}
    if ($table.Cell(2,1).Shape.TextFrame.TextRange.Text -ne '调研') {throw '邻格内容变化'}
    if ($table.Cell(1,1).Shape.Width -ne 280 -or $table.Cell(1,1).Shape.TextFrame.TextRange.Text -ne '交付汇总') {throw '合并区变化'}
    if ($table.Rows.Count -ne 3 -or $table.Columns.Count -ne 3 -or $table.Rows.Item(1).Height -ne 60 -or $table.Columns.Item(2).Width -ne 160) {throw '行列尺寸变化'}
    "$saved 已独立确认目标格、空白格、邻格、合并区和行列尺寸。"
} finally { $deck.Close() }

# 只改副本的表格 XML，模拟零行高和无列定义，检查原件、界面和真实保存结果。
foreach ($mode in 'table-auto','table-unavailable') {
    $copy = Join-Path $dir "$mode.pptx"
    Copy-Item -LiteralPath $original -Destination $copy
    $zip = [IO.Compression.ZipFile]::Open($copy,'Update')
    try {
        $part = $zip.GetEntry('ppt/slides/slide1.xml')
        $xml = [xml]::new()
        $stream = $part.Open()
        try { $xml.Load($stream) } finally { $stream.Dispose() }
        $ns = [Xml.XmlNamespaceManager]::new($xml.NameTable)
        $ns.AddNamespace('a','http://schemas.openxmlformats.org/drawingml/2006/main')
        if ($mode -eq 'table-auto') {
            $xml.SelectSingleNode('//a:tbl/a:tr[2]', $ns).SetAttribute('h','0')
        } else {
            $xml.SelectSingleNode('//a:tbl/a:tblGrid', $ns).RemoveAll()
        }
        $stream = $part.Open()
        try { $stream.SetLength(0); $xml.Save($stream) } finally { $stream.Dispose() }
    } finally { $zip.Dispose() }
    $run = node (Join-Path $PSScriptRoot 'verify-desktop-editor.cjs') $copy $edge "--$mode"
    if ($LASTEXITCODE) { throw "表格兼容性验证失败 $mode" }
    $saved = ($run | ConvertFrom-Json).sample
    $deck = $app.Presentations.Open($saved,-1,0,0)
    try {
        $page = $deck.Slides.Item(1)
        if ($mode -eq 'table-auto') {
            if ($page.Shapes.Item('交付表格').Table.Rows.Item(2).Height -ne 72) { throw '手动行高未写回' }
        } elseif ($page.Shapes.Item(2).TextFrame.TextRange.Text -ne '同页更新') { throw '异常表格阻止了同页文字保存' }
        "$mode 已通过 PowerPoint 重开验证"
    } finally { $deck.Close() }
}
