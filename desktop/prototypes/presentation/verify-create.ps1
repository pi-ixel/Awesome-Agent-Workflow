[CmdletBinding(DefaultParameterSetName='Create')]
param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory,ParameterSetName='Create')][string]$OfficeCli,
    [Parameter(Mandatory,ParameterSetName='Existing')][string]$Sample,
    [Parameter(ParameterSetName='Existing')][switch]$Multiline
)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
if($Sample){
    $source=(Resolve-Path -LiteralPath $Sample).Path
    $hash=(Get-FileHash -LiteralPath $source).Hash
    $app=New-Object -ComObject PowerPoint.Application
    $deck=$app.Presentations.Open($source,-1,0,0)
    try {
        $pageCount=$deck.Slides.Count
        $firstCount=$deck.Slides.Item(1).Shapes.Count
    } finally {$deck.Close()}
    $mode=if($Multiline){'plain-flow'}else{'textbox'}
    $result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
    if($LASTEXITCODE){throw '文本框插入的浏览器验收失败'}
    $result=$result | ConvertFrom-Json
    if((Get-FileHash -LiteralPath $source).Hash -ne $hash){throw '验收样本被修改'}
    $saved=Join-Path $result.work (Split-Path -Leaf $source)
    $deck=$app.Presentations.Open($saved,-1,0,0)
    try {
        if($deck.Slides.Count -ne ($pageCount + 1)){throw '页数异常'}
        $shapes=$deck.Slides.Item(1).Shapes
        if($shapes.Count -ne ($firstCount + 2)){throw '形状数量异常'}
        $titles='项目计划','Agent 已核对'
        $paragraphCounts=1,1
        if($Multiline){
            $titles="项目计划`r待确认","Agent 已核对`r`r交付完成"
            $paragraphCounts=2,3
        }
        for($i=0;$i -lt $titles.Count;$i++){
            $shape=$shapes.Item($firstCount + 1 + $i)
            $range=$shape.TextFrame.TextRange
            if($shape.Type -ne 17 -or $range.Text -ne $titles[$i] -or $range.Font.Size -ne 24 -or $range.Paragraphs().Count -ne $paragraphCounts[$i]){
                throw "文本框样式、内容或段落数异常：$($shape.Name)"
            }
            if ($range.Characters(1,1).Font.Color.RGB -ne 0x242120) { throw '文本框的默认字色异常' }
            if ($Multiline -and $i -eq 0 -and ($range.Characters(1,2).Font.Bold -ne -1 -or $range.Characters(3,2).Font.Bold -ne 0)) { throw '画布设置的局部粗体未保存' }
            if ($Multiline -and $i -eq 1) {
                $last=$range.Paragraphs(3,1)
                if ($last.Characters(1,2).Font.Color.RGB -ne 0x996431 -or $last.Characters(3,2).Font.Color.RGB -ne 0x242120) { throw 'CLI 设置的局部字色未保存' }
            }
        }
        if($deck.Slides.Item(2).Shapes.Count){throw '新增页不是空白页'}
        "$saved 已验证画布和 CLI 插入、显式保存、PowerPoint 原格式重开。"
    } finally {$deck.Close()}
    return
}
$program=$env:AAW_SLIDES_EXE
if(!$program){$program=Join-Path $PSScriptRoot 'target/release/aaw-slides.exe'}
$cliResult=& $program create (Join-Path $dir '空白演示文稿')
if($LASTEXITCODE){throw 'CLI 新建失败'}
$cliDeck=Join-Path $dir '空白演示文稿.pptx'
if(!(Test-Path -LiteralPath $cliDeck) -or ($cliResult | ConvertFrom-Json).slides -ne 1){throw '新建文件或页数不正确'}
$demo=Join-Path $dir '项目计划.pptx'
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $demo $dir $edge create
if($LASTEXITCODE){throw '新建草稿浏览器验收失败'}
$saved=Join-Path ($result | ConvertFrom-Json).work (Split-Path -Leaf $demo)
$app=New-Object -ComObject PowerPoint.Application
foreach($file in @($cliDeck,$saved)){
    $validation=& $OfficeCli validate $file --json | ConvertFrom-Json
    if($LASTEXITCODE -or !$validation.success){throw 'Open XML 校验失败'}
    $deck=$app.Presentations.Open($file,-1,0,0)
    try {
        $expected=if($file -eq $cliDeck){1}else{2}
        if($deck.Slides.Count -ne $expected){throw "页数异常 $file"}
        if($deck.PageSetup.SlideWidth -ne 960 -or $deck.PageSetup.SlideHeight -ne 540){throw '不是 16:9 宽屏'}
        foreach($slide in $deck.Slides){
            if(($expected -eq 1 -or $slide.SlideIndex -eq 2) -and $slide.Shapes.Count){throw '空白页包含对象'}
            if($slide.CustomLayout.Name -ne 'Blank'){throw '缺少空白版式'}
        }
        if($expected -eq 2) {
            $page=$deck.Slides.Item(1)
            if($page.Shapes.Count -ne 2 -or $page.Shapes.Item(1).TextFrame.TextRange.Text -ne '项目计划' -or $page.Shapes.Item(2).TextFrame.TextRange.Text -ne 'Agent 已核对'){throw '新建草稿中的手动及 CLI 文本框不一致'}
        }
        "$file 通过 OfficeCLI 校验和 PowerPoint 重开，共 $expected 张 16:9 幻灯片。"
    } finally {$deck.Close()}
}
