param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$OfficeCli,
    [switch]$Relative
)
$ErrorActionPreference = 'Stop'
$directory = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$office = (Resolve-Path -LiteralPath $OfficeCli).Path
$sample = Join-Path $directory '指定插入层级.pptx'
$reference = Join-Path $directory 'OfficeCLI 对照.pptx'
$image = Join-Path $directory 'image.png'
Add-Type -AssemblyName System.Drawing
$bitmap = [Drawing.Bitmap]::new(48, 24)
$painter = [Drawing.Graphics]::FromImage($bitmap)
try {
    $painter.Clear([Drawing.Color]::SeaGreen)
    $bitmap.Save($image, [Drawing.Imaging.ImageFormat]::Png)
} finally { $painter.Dispose(); $bitmap.Dispose() }
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $slide = $deck.Slides.Add(1, 12)
    $first = $slide.Shapes.AddShape(1, 60, 80, 160, 120)
    $first.Name = '原有形状甲'
    $last = $slide.Shapes.AddShape(1, 90, 110, 180, 125)
    $last.Name = '原有形状乙'
    $ids = $first.Id, $last.Id
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }
$hash = (Get-FileHash -LiteralPath $sample).Hash
Copy-Item -LiteralPath $sample -Destination $reference
function Office-Command([string[]]$arguments) {
    $result = & $office @arguments --json | ConvertFrom-Json
    if ($LASTEXITCODE -or !$result.success) { throw "OfficeCLI 对照失败 $arguments" }
    $result
}
$mode = 'insert-stack'
$objectPage = 1
if ($Relative) {
    $mode = 'insert-relative'
    $objectPage = 2
    Office-Command @('add', $reference, '/slide[1]', '--type', 'shape', '--before', '/slide[1]/shape[1]') | Out-Null
    $added = Office-Command @('add', $reference, '/slide[1]', '--type', 'textbox', '--before', "/slide[1]/shape[@id=$($ids[0])]", '--prop', 'text=置于中间')
    $textbox = ($added.data -split ' at ')[1]
    Office-Command @('add', $reference, '/slide[1]', '--type', 'picture', '--before', $textbox, '--prop', "path=$image") | Out-Null
    # OfficeCLI 1.0.163 的相邻路径对表格和连线写入了不同层级，对照文稿用显式位置。
    Office-Command @('add', $reference, '/slide[1]', '--type', 'table', '--index', '4', '--prop', 'rows=2', '--prop', 'cols=2') | Out-Null
    Office-Command @('add', $reference, '/slide[1]', '--type', 'connector') | Out-Null
    Office-Command @('add', $reference, '/', '--type', 'slide', '--before', '/slide[1]') | Out-Null
    Office-Command @('add', $reference, '/', '--type', 'slide', '--after', '/slide[2]') | Out-Null
} else {
    Office-Command @('add', $reference, '/slide[1]', '--type', 'shape', '--prop', 'zorder=back') | Out-Null
    $added = Office-Command @('add', $reference, '/slide[1]', '--type', 'textbox', '--prop', 'text=置于中间')
    $textbox = ($added.data -split ' at ')[1]
    Office-Command @('set', $reference, $textbox, '--prop', 'zorder=2') | Out-Null
    Office-Command @('add', $reference, '/slide[1]', '--type', 'picture', '--index', '1', '--prop', "path=$image") | Out-Null
    Office-Command @('add', $reference, '/slide[1]', '--type', 'table', '--index', '4', '--prop', 'rows=2', '--prop', 'cols=2') | Out-Null
    Office-Command @('add', $reference, '/slide[1]', '--type', 'connector') | Out-Null
}
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $directory $edge $mode
if ($LASTEXITCODE) { throw '插入层级的 CLI 和草稿验收失败' }
$result = $result | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $sample).Hash -ne $hash) { throw '原样本发生变化' }
function Read-Order([string]$file) {
    $document = $app.Presentations.Open($file, -1, 0, 0)
    try {
        if ($Relative -and ($document.Slides.Count -ne 3 -or
            $document.Slides.Item(1).Shapes.Count -ne 0 -or $document.Slides.Item(3).Shapes.Count -ne 0)) {
            throw '相邻插页重开后位置不符'
        }
        foreach ($shape in $document.Slides.Item($objectPage).Shapes) {
            if ($shape.Name -like '原有形状*') { $shape.Name }
            elseif ($shape.HasTable -eq -1) { 'table' }
            elseif ($shape.Connector -eq -1) { 'connector' }
            elseif ($shape.Type -eq 13) { 'picture' }
            elseif ($shape.HasTextFrame -eq -1 -and $shape.TextFrame.TextRange.Text -eq '置于中间') { 'textbox' }
            else { 'shape' }
        }
        $original = @($document.Slides.Item($objectPage).Shapes | Where-Object Name -Like '原有形状*')
        if (($original.Id -join ',') -ne ($ids -join ',')) { throw '原有形状的 ID 发生变化' }
    } finally { $document.Close() }
}
$expected = @(Read-Order $reference)
$actual = @(Read-Order $result.saved)
$target = 'shape', 'picture', 'textbox', '原有形状甲', 'table', '原有形状乙', 'connector'
if (($actual -join ',') -ne ($target -join ',') -or ($actual -join ',') -ne ($expected -join ',')) {
    throw "PowerPoint 重开后的层级不匹配 实际 $($actual -join ',') 对照 $($expected -join ',')"
}
[pscustomobject]@{ Saved = $result.saved; Order = $actual } | ConvertTo-Json -Compress
