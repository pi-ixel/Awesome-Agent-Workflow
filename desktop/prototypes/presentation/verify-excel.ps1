# Windows integration test. Uses the real system clipboard and a temporary workbook.
param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$file=Join-Path $dir 'excel.pptx'
$app=New-Object -ComObject PowerPoint.Application
$d=$app.Presentations.Add(0)
try {
    $s=$d.Slides.Add(1,12)
    $s.Shapes.AddTable(3,3,72,72,480,180).Table.Cell(1,1).Shape.TextFrame.TextRange.Text='before'
    $d.SaveAs($file,24)
} finally { $d.Close() }

$xl=New-Object -ComObject Excel.Application
try {
    $wb=$xl.Workbooks.Add()
    $ws=$wb.Worksheets.Item(1)
    $ws.Range('A1').Value2='华东'
    $ws.Range('B1').Value2='华南'
    $ws.Range('A2').Value2=12.0
    $ws.Range('B2').Formula='=A2*2'
    $ws.Range('A1:B1').Font.Bold=$true
    $ws.Range('A1:B1').Font.Color=255
    $ws.Range('A1:B1').Interior.Color=65535
    $ws.Range('A3:B3').Merge()
    $ws.Range('A3').Value2="销售`n汇总"
    $ws.Range('A1:B3').Copy() | Out-Null
    node "$PSScriptRoot/verify-excel.cjs" $file
    if ($LASTEXITCODE) { throw 'Editor clipboard test failed' }
    $ws.Paste($ws.Range('G1'))
    $h=$ws.Range('G1')
    if ($h.Text -ne '华东' -or $ws.Range('H2').Text -ne '24' -or !$h.Font.Bold -or
        $h.Font.Color -ne 255 -or $h.Interior.Color -ne 65535 -or $ws.Range('H2').HasFormula -or
        $ws.Range('G3').MergeArea.Columns.Count -ne 2 -or $ws.Range('G3').Value2 -ne "销售`n汇总") {
        throw 'Excel round trip failed'
    }
} finally {
    if ($wb) { $wb.Close($false) }
    $xl.Quit()
}
$d=$app.Presentations.Open($file,-1,0,0)
try {
    $s=$d.Slides.Item(1)
    if ($s.Shapes.Count -ne 2) { throw 'New table missing' }
    foreach ($shape in $s.Shapes) {
        $tb=$shape.Table
        $c=$tb.Cell(1,1).Shape
        $r=$c.TextFrame.TextRange
        $merged=$tb.Cell(3,1).Shape
        if ($r.Text -ne '华东' -or $r.Font.Bold -ne -1 -or $r.Font.Size -ne 11 -or
            $r.Characters(1,1).Font.Color.RGB -ne 255 -or $c.Fill.ForeColor.RGB -ne 65535 -or
            $tb.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '24' -or
            $merged.Width -ne $c.Width*2 -or $merged.TextFrame.TextRange.Text -ne "销售`r汇总") {
            throw 'PowerPoint readback failed'
        }
    }
    'Excel two-way clipboard and both PowerPoint tables passed'
} finally { $d.Close() }
