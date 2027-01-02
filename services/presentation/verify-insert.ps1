param([Parameter(Mandatory)][string]$Sample,[Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$fixture=Join-Path $dir '带备注的项目复盘.pptx'
$pp=New-Object -ComObject PowerPoint.Application
$source=$pp.Presentations.Open((Resolve-Path $Sample).Path,-1,0,0)
try {
    $source.Slides.Item(2).NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text='核对本周交付记录'
    $shape=$source.Slides.Item(2).Shapes.AddTable(2,2,64,280,420,72)
    $shape.Name='交付表'
    $table=$shape.Table
    $table.Cell(1,1).Merge($table.Cell(1,2))
    $table.Cell(1,1).Shape.TextFrame.TextRange.Text='交付清单'
    $table.Cell(2,2).Shape.TextFrame.TextRange.Text='待复核'
    foreach($cell in @($table.Cell(1,1),$table.Cell(2,2))) {
        $cell.Shape.TextFrame.TextRange.Font.Size=18
        $cell.Shape.Fill.ForeColor.RGB=0xECE8DD
        $cell.Shape.TextFrame.TextRange.Font.Color.RGB=0x302010
    }
    $source.SaveCopyAs($fixture,24)
    $originalIds=@($source.Slides | ForEach-Object {$_.SlideID})
} finally {$source.Close()}
$hash=(Get-FileHash -LiteralPath $fixture).Hash
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $fixture $dir (Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe') insert
if ($LASTEXITCODE) {throw '页面新增和复制浏览器验收失败'}
if ((Get-FileHash -LiteralPath $fixture).Hash -ne $hash){throw '验收样本被修改'}
$saved=Join-Path ($result|ConvertFrom-Json).work (Split-Path -Leaf $fixture)
$deck=$pp.Presentations.Open($saved,-1,0,0)
try {
    $ids=@($deck.Slides | ForEach-Object {$_.SlideID})
    if($ids.Count -ne 5 -or ($ids | Select-Object -Unique).Count -ne 5 -or ($ids[0,1,4] -join ',') -ne ($originalIds -join ',')){throw '新增页面破坏了原页顺序或标识'}
    $original=$deck.Slides.Item(2)
    $copy=$deck.Slides.Item(3)
    if($original.Shapes.Item(2).TextFrame.TextRange.Text -ne '本周交付（修订）' -or $copy.Shapes.Item(2).TextFrame.TextRange.Text -ne '下一轮交付'){throw '复制页未保留草稿内容或回写到了源页'}
    if($copy.CustomLayout.Name -ne $original.CustomLayout.Name -or $copy.Shapes.Count -ne $original.Shapes.Count){throw '副本版式不一致'}
    for($i=1;$i -le $copy.Shapes.Count;$i++){
        foreach($field in 'Left','Top','Width','Height','Rotation'){
            if([Math]::Abs($copy.Shapes.Item($i).$field - $original.Shapes.Item($i).$field) -gt 0.05){throw "副本的第 $i 个形状 $field 不一致"}
        }
    }
    if($deck.Slides.Item(4).Shapes.Count -ne 0){throw '新建页面不是空白'}
    $originalTable=$original.Shapes.Item('交付表').Table
    $copiedTable=$copy.Shapes.Item('交付表').Table
    if($originalTable.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '待复核' -or $copiedTable.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '已验收'){throw '副本表格内容未独立保存'}
    if($copiedTable.Cell(1,1).Shape.Width -lt 419 -or $copiedTable.Cell(1,1).Shape.TextFrame.TextRange.Text -ne '交付清单'){throw '复制时丢失合并表头'}
    $notes=$copy.NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange
    if($notes.Text -ne '核对本周交付记录'){throw '未复制备注'}
    $notes.Text='副本备注'
    if($original.NotesPage.Shapes.Placeholders.Item(2).TextFrame.TextRange.Text -ne '核对本周交付记录'){throw '副本备注仍指向原页'}
    $deck.Saved=-1
    "$saved 已用 PowerPoint 确认五页顺序、对象几何、独立文本和表格、备注与空白页。"
}finally{$deck.Close()}
