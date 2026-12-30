param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory -Force).FullName
$sample = Join-Path $dir '原生嵌套组合.pptx'
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
function Add-Color($page, [string]$name, [single]$x, [single]$y, [int]$rgb) {
    $shape = $page.Shapes.AddShape(1, $x, $y, 70, 42)
    $shape.Name = $name
    $shape.Fill.ForeColor.RGB = $rgb
    $shape.Line.Visible = 0
    $shape
}
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $page = $deck.Slides.Add(1, 12)
    $red = Add-Color $page '红色成员' 100 100 0x4546EB
    $green = Add-Color $page '绿色成员' 210 100 0x65962B
    $inner = $page.Shapes.Range(@($red.Name, $green.Name)).Group()
    $inner.Name = '内层组合'
    $inner.Rotation = 18
    $blue = Add-Color $page '蓝色成员' 335 170 0xD98522
    $label = $page.Shapes.AddTextbox(1, 130, 240, 230, 42)
    $label.Name = '组内文本'
    $label.TextFrame.TextRange.Text = '修改前的组合成员'
    $outer = $page.Shapes.Range(@($inner.Name, $blue.Name, $label.Name)).Group()
    $outer.Name = '外层组合'
    $outer.Left = $outer.Left + 185
    $outer.Top = $outer.Top + 45
    $outer.LockAspectRatio = 0
    $outer.Width = $outer.Width * 1.5
    $outer.Height = $outer.Height * 0.85
    $outer.Rotation = 32
    $outer.Flip(0)
    Add-Color $page '组外上层' 380 420 0x7848AB | Out-Null
    $deck.SaveAs($sample, 24)
    $page.Export((Join-Path $dir 'reference-1.png'), 'PNG', 1280, 720)
} finally { $deck.Close() }
function Read-NativeGroup([string]$file) {
    $package = [IO.Compression.ZipFile]::OpenRead($file)
    try {
        $stream = [IO.StreamReader]::new($package.GetEntry('ppt/slides/slide1.xml').Open())
        try { [xml]$part = $stream.ReadToEnd() } finally { $stream.Dispose() }
        $ns = [Xml.XmlNamespaceManager]::new($part.NameTable)
        $ns.AddNamespace('p', 'http://schemas.openxmlformats.org/presentationml/2006/main')
        $ns.AddNamespace('a', 'http://schemas.openxmlformats.org/drawingml/2006/main')
        $tree = $part.SelectSingleNode('//p:spTree', $ns)
        if ($tree.SelectNodes('./p:grpSp/p:grpSp/p:sp', $ns).Count -ne 2) {
            throw 'PPTX 包未保留原生嵌套组合'
        }
        $text = $tree.SelectSingleNode('./p:grpSp/p:sp[p:nvSpPr/p:cNvPr/@name="组内文本"]//a:t', $ns)
        $content = $text.InnerText
        $text.InnerText = ''
        @{ Hierarchy = $tree.OuterXml; Text = $content }
    } finally { $package.Dispose() }
}
function Read-PowerPointGroup([string]$file) {
    $opened = $app.Presentations.Open($file, -1, 0, 0)
    try {
        $page = $opened.Slides.Item(1)
        $group = $page.Shapes.Item(1)
        # PowerPoint's automation API flattens the nested groups during load.
        if ($page.Shapes.Count -ne 2 -or $group.Name -ne '外层组合' -or $group.GroupItems.Count -ne 4) {
            throw 'PowerPoint 重开后的组合异常'
        }
        $geometry = for ($i = 1; $i -le $group.GroupItems.Count; $i++) {
            $member = $group.GroupItems.Item($i)
            @($member.Name, $member.Id, $member.Left, $member.Top, $member.Width, $member.Height, $member.Rotation) -join '|'
        }
        @{ Geometry = $geometry -join ','; Text = $group.GroupItems.Item(4).TextFrame.TextRange.Text }
    } finally { $opened.Close() }
}
$sourceGroup = Read-NativeGroup $sample
$sourceLayout = Read-PowerPointGroup $sample
$initial = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'nested-groups'
if ($LASTEXITCODE) { throw 'PPTX 组合视觉验收失败' }
$report = $result | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $sample).Hash -ne $initial) { throw '样本原件发生变化' }
$saved = Join-Path $report.work (Split-Path -Leaf $sample)
$savedGroup = Read-NativeGroup $saved
$savedLayout = Read-PowerPointGroup $saved
if ($savedGroup.Hierarchy -cne $sourceGroup.Hierarchy -or $savedGroup.Text -cne $report.updated -or
    $savedLayout.Geometry -cne $sourceLayout.Geometry -or $savedLayout.Text -cne $report.updated) {
    throw '保存后组合层级、几何或组内文字异常'
}
$result

$authorDir = (New-Item -ItemType Directory -Path (Join-Path $dir 'authoring') -Force).FullName
$source = Join-Path $authorDir '未组合.pptx'
$deck = $app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth = 960
    $deck.PageSetup.SlideHeight = 540
    $page = $deck.Slides.Add(1, 12)
    $first = Add-Color $page '待组合一' 100 100 0x4546EB
    $first.Width = 135
    Add-Color $page '中间对象' 180 100 0x65962B | Out-Null
    $second = Add-Color $page '待组合二' 350 100 0xD98522
    Add-Color $page '最上层对象' 500 100 0x7848AB | Out-Null
    $deck.SaveAs($source, 24)
    $native = $page.Shapes.Range(@($first.Name, $second.Name)).Group()
    $page.Export((Join-Path $authorDir 'reference-1.png'), 'PNG', 1280, 720)
} finally { $deck.Close() }
function Read-Stack([string]$file) {
    $opened = $app.Presentations.Open($file, -1, 0, 0)
    try {
        $slide = $opened.Slides.Item(1)
        $layers = for ($i = 1; $i -le $slide.Shapes.Count; $i++) {
            $shape = $slide.Shapes.Item($i)
            if ($shape.Type -eq 6) {
                $members = for ($j = 1; $j -le $shape.GroupItems.Count; $j++) {
                    $member = $shape.GroupItems.Item($j)
                    @($member.Name, $member.Left, $member.Top, $member.Width, $member.Height) -join ':'
                }
                '[' + ($members -join ',') + ']'
            } else {
                @($shape.Name, $shape.Left, $shape.Top, $shape.Width, $shape.Height) -join ':'
            }
        }
        $layers -join '|'
    } finally { $opened.Close() }
}
$expected = Read-Stack $source
$rows = $expected.Split('|')
$originalHash = (Get-FileHash -LiteralPath $source).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $authorDir $edge 'group-authoring'
if ($LASTEXITCODE) { throw 'PPTX 组合操作验收失败' }
$output = $report | ConvertFrom-Json
$expectedGroup = $rows[1] + '|[' + $rows[0] + ',' + $rows[2] + ']|' + $rows[3]
$expectedRelease = @($rows[1], $rows[0], $rows[2], $rows[3]) -join '|'
if ((Read-Stack $output.grouped) -cne $expectedGroup -or (Read-Stack $output.ungrouped) -cne $expectedRelease) {
    throw 'PowerPoint 重开后的组合、成员位置或叠放顺序异常'
}
if ((Get-FileHash -LiteralPath $source).Hash -ne $originalHash) { throw '样本原件发生变化' }
$report

$transformDir = (New-Item -ItemType Directory -Path (Join-Path $dir 'transform') -Force).FullName
$opened = $app.Presentations.Open($output.grouped, -1, 0, 0)
try {
    $page = $opened.Slides.Item(1)
    $native = $page.Shapes.Item(2)
    if ($native.Type -ne 6) { throw '缺少供变换测试使用的组合' }
    $native.LockAspectRatio = 0
    $native.Width = 340
    $native.Height = 63
    $native.Rotation = 18
    $native.Left = 40
    $native.Top = 185
    $page.Export((Join-Path $transformDir 'reference-1.png'), 'PNG', 1280, 720)
} finally { $opened.Close() }
$groupHash = (Get-FileHash -LiteralPath $output.grouped).Hash
$report = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $output.grouped $transformDir $edge 'group-transform'
if ($LASTEXITCODE) { throw 'PPTX 整组变换验收失败' }
if ((Get-FileHash -LiteralPath $output.grouped).Hash -ne $groupHash) { throw '组合样本原件发生变化' }
$verified = $report | ConvertFrom-Json
$opened = $app.Presentations.Open($verified.saved, -1, 0, 0)
try {
    $native = $opened.Slides.Item(1).Shapes.Item(2)
    if ($native.Type -ne 6 -or $native.GroupItems.Count -ne 2 -or
        [Math]::Abs($native.Left - 40) -gt 0.002 -or [Math]::Abs($native.Top - 185) -gt 0.002 -or
        [Math]::Abs($native.Width - 340) -gt 0.002 -or [Math]::Abs($native.Height - 63) -gt 0.002 -or
        [Math]::Abs($native.Rotation - 18) -gt 0.002) {
        throw 'PowerPoint 重开后的组合尺寸、位置或旋转异常'
    }
} finally { $opened.Close() }
$report
