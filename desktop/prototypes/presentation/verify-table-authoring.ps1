param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$source=Join-Path $dir '新建表格.pptx'
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    [void]$deck.Slides.Add(1,12)
    $deck.SaveAs($source,24)
} finally { $deck.Close() }
$original=(Get-FileHash -LiteralPath $source).Hash
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$run=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge 'table-authoring'
if ($LASTEXITCODE) { throw '新建、合并和拆分表格的交互验证失败' }
$run=$run|ConvertFrom-Json
if ((Get-FileHash -LiteralPath $source).Hash -ne $original) { throw '验证样本原件发生变化' }
$joined="阶段`r交付`r复核`r结论"
$joinedFile=Join-Path $run.work '合并.pptx'
$merged=$app.Presentations.Open($joinedFile,-1,0,0)
$mergedDir=(New-Item -ItemType Directory -Path (Join-Path $dir 'merged')).FullName
try {
    $slide=$merged.Slides.Item(1)
    $frame=$slide.Shapes.Item(1)
    $table=$frame.Table
    $anchor=$table.Cell(1,1).Shape
    if ($anchor.TextFrame.TextRange.Text -ne $joined -or $table.Rows.Count -ne 2 -or
        $table.Columns.Count -ne 2 -or $anchor.Width -ne $frame.Width -or $anchor.Height -ne $frame.Height -or
        [Math]::Abs($frame.Height-93.6) -gt 0.05) {
        throw '合并后的文字顺序或边界不一致'
    }
    $height=[int][Math]::Round(1280*$merged.PageSetup.SlideHeight/$merged.PageSetup.SlideWidth)
    $slide.Export((Join-Path $mergedDir 'reference-1.png'),'PNG',1280,$height)
} finally { $merged.Close() }
$mergedComparison=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $joinedFile $mergedDir $edge 'table-grid-preview'
if ($LASTEXITCODE) { throw 'PowerPoint 重开后合并表格像素对照失败' }
$mergedComparison
$edited=Join-Path $run.work (Split-Path -Leaf $source)
$saved=$app.Presentations.Open($edited,-1,0,0)
try {
    $page=$saved.Slides.Item(1)
    if ($page.Shapes.Count -ne 2) { throw '缺少保存后的表格' }
    $split=$page.Shapes.Item(1).Table
    if ($split.Cell(1,1).Shape.Width -ne $split.Columns.Item(1).Width -or
        $split.Cell(1,1).Shape.TextFrame.TextRange.Text -ne $joined -or
        $split.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '' -or
        [Math]::Abs($split.Rows.Item(1).Height-93.6) -gt 0.05 -or
        $split.Rows.Item(2).Height -ne 33) {
        throw '拆分结果不一致'
    }
    $named=$page.Shapes.Item('里程碑').Table
    if ($named.Columns.Item(1).Width -ne 82 -or $named.Columns.Item(2).Width -ne 116 -or
        $named.Cell(1,1).Shape.TextFrame.TextRange.Text -ne "项目`r进度" -or
        $named.Cell(2,2).Shape.TextFrame.TextRange.Text -ne '完成' -or
        $named.Cell(1,1).Shape.Fill.ForeColor.RGB -ne 0xF6E8DC) {
        throw 'CLI 创建的表格在 PowerPoint 中数据、样式或列宽不一致'
    }
    $height=[int][Math]::Round(1280*$saved.PageSetup.SlideHeight/$saved.PageSetup.SlideWidth)
    $page.Export((Join-Path $dir 'reference-1.png'),'PNG',1280,$height)
} finally { $saved.Close() }
$comparison=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $edited $dir $edge 'table-grid-preview'
if ($LASTEXITCODE) { throw 'PowerPoint 重开后表格像素对照失败' }
$comparison
