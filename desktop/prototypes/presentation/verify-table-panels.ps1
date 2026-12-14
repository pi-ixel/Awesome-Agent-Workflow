param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$Edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app = New-Object -ComObject PowerPoint.Application
foreach ($scenario in 'grid', 'merged', 'stress') {
    $file = Join-Path $dir "$scenario.pptx"
    $doc = $app.Presentations.Add(0)
    try {
        $slide = $doc.Slides.Add(1,12)
        $rows, $cols = if ($scenario -eq 'stress') { 20,10 } else { 3,3 }
        $table = $slide.Shapes.AddTable($rows,$cols,60,60,600,180).Table
        $table.ApplyStyle('{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}', $true)
        foreach ($r in 1..$rows) {
            foreach ($c in 1..$cols) {
                $table.Cell($r,$c).Shape.TextFrame.TextRange.Text = "R$r-C$c"
            }
        }
        if ($scenario -eq 'merged') {
            $table.Cell(1,1).Merge($table.Cell(1,2))
            $slide.Shapes.AddTextbox(1,72,320,210,48).TextFrame.TextRange.Text = '同页对象'
        }
        $doc.SaveAs($file,24)
    } finally { $doc.Close() }

    $run = node (Join-Path $PSScriptRoot 'verify-desktop-editor.cjs') $file $Edge --table-panels
    if ($LASTEXITCODE) { throw "$scenario 表格交互回归失败" }
    $run
    if ($scenario -eq 'merged') {
        node (Join-Path $PSScriptRoot 'verify-desktop-editor.cjs') $file $Edge --table-inspector
        if ($LASTEXITCODE) { throw '表格属性栏与多格填充回归失败' }
    }
    if ($scenario -ne 'grid') { continue }
    $result = $run[-1] | ConvertFrom-Json
    $doc = $app.Presentations.Open($result.sample,-1,0,0)
    try {
        $table = $doc.Slides.Item(1).Shapes.Item(1).Table
        $cell = $table.Cell(1,1)
        $text = $cell.Shape.TextFrame
        if ($table.Rows.Count -ne 3 -or $table.Columns.Count -ne 3 -or
            $text.TextRange.Text -ne "R1-C1`rR1-C2`rR2-C1`rR2-C2" -or $text.TextRange.Font.Bold -ne -1 -or
            [Math]::Abs($text.MarginLeft - 8.1) -gt 0.01 -or [Math]::Abs($text.MarginTop - 7.2) -gt 0.01 -or
            $cell.Borders.Item(1).ForeColor.RGB -ne $doc.SlideMaster.Theme.ThemeColorScheme.Colors(1).RGB -or
            $cell.Borders.Item(4).ForeColor.RGB -ne 0x00C0FF -or
            [Math]::Abs($cell.Borders.Item(4).Weight - 2.25) -gt 0.01 -or
            $table.Cell(3,2).Borders.Item(3).ForeColor.RGB -ne 0x965A21 -or
            [Math]::Abs($table.Cell(3,2).Borders.Item(3).Weight - 3) -gt 0.01) {
            throw 'PowerPoint 回读的表格结构、文字、边距或边框不符'
        }
    } finally { $doc.Close() }
}
