param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$Palette,[switch]$Fonts)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    $page=$deck.Slides.Add(1,12)
    $rectangle=$page.Shapes.AddShape(1,80,90,240,145)
    $rectangle.Fill.ForeColor.ObjectThemeColor=5
    $rectangle.Line.ForeColor.ObjectThemeColor=8
    $rectangle.Line.Weight=2.25
    $ellipse=$page.Shapes.AddShape(9,440,90,180,145)
    $line=$page.Shapes.AddConnector(1,170,390,540,450)
    $line.Line.ForeColor.ObjectThemeColor=7
    if($Palette){
        $ellipse.Fill.ForeColor.RGB=0x6BA255
        $page.Duplicate() | Out-Null
    }
    if($Fonts){
        foreach($sampleText in @(
            @{Name='主题标题'; Text='Heading 标题 العربية'; Role='mj'},
            @{Name='主题正文'; Text='Body 正文 العربية'; Role='mn'},
            @{Name='固定字体'; Text='Fixed 固定 العربية'; Role=''}
        )){
            $box=$page.Shapes.AddTextbox(1,64,240+40*($page.Shapes.Count-3),610,34)
            $box.Name=$sampleText.Name
            $box.TextFrame.TextRange.Text=$sampleText.Text
            $type=$box.TextFrame.TextRange.Font
            $type.Size=20
            $type.NameAscii=if($sampleText.Role){'+{0}-lt' -f $sampleText.Role}else{'Courier New'}
            $type.NameFarEast=if($sampleText.Role){'+{0}-ea' -f $sampleText.Role}else{'Microsoft YaHei'}
            $type.NameComplexScript=if($sampleText.Role){'+{0}-cs' -f $sampleText.Role}else{'Arial'}
        }
    }
    $deck.SaveAs((Join-Path $dir '主题.pptx'),24)
    $height=[int][Math]::Round(1280*$deck.PageSetup.SlideHeight/$deck.PageSetup.SlideWidth)
} finally {$deck.Close()}

$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$extension='pptx'
$sample=Join-Path $dir "主题.$extension"
$hash=(Get-FileHash -LiteralPath $sample).Hash
$references=(New-Item -ItemType Directory -Path (Join-Path $dir $extension)).FullName
$original=$app.Presentations.Open($sample,-1,0,0)
try {$original.Slides.Item(1).Export((Join-Path $references 'reference-1.png'),'PNG',1280,$height)}
finally {$original.Close()}
$mode=if($Fonts){'theme-fonts'}elseif($Palette){'theme-palette'}else{'theme'}
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $references $edge $mode
if($LASTEXITCODE){throw "$extension 主题继承验收失败"}
if((Get-FileHash -LiteralPath $sample).Hash -ne $hash){throw '验收样本被改写'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $sample)
if($Palette -or $Fonts){
    function Read-PackageHashes([string]$Path){
        $zip=[IO.Compression.ZipFile]::OpenRead($Path)
        try {
            $hashes=@{}
            foreach($entry in $zip.Entries){
                $stream=$entry.Open()
                try {$hashes[$entry.FullName]=(Get-FileHash -InputStream $stream).Hash}
                finally {$stream.Dispose()}
            }
            $hashes
        } finally {$zip.Dispose()}
    }
    $before=Read-PackageHashes $sample
    $after=Read-PackageHashes $edited
    $modified=@($before.Keys|Where-Object {$before[$_] -ne $after[$_]})
    if($before.Count -ne $after.Count -or $modified.Count -ne 1 -or $modified[0] -ne 'ppt/theme/theme1.xml'){
        throw "保存主题修改了意外的部件：$modified"
    }
}
$doc=$app.Presentations.Open($edited,-1,0,0)
try {
    if($Fonts){
        $scheme=$doc.Slides.Item(1).Design.SlideMaster.Theme.ThemeFontScheme
        $major=@(1,3,2|ForEach-Object {$scheme.MajorFont($_).Name})
        $minor=@(1,3,2|ForEach-Object {$scheme.MinorFont($_).Name})
        if(($major -join '|') -ne 'Times New Roman|SimSun|Tahoma' -or ($minor -join '|') -ne 'Consolas|Microsoft YaHei|Arial'){
            throw "PowerPoint 重开后主题字体不匹配：标题 $major，正文 $minor"
        }
        $fixed=$doc.Slides.Item(1).Shapes.Item('固定字体').TextFrame.TextRange.Font
        if($fixed.NameAscii -ne 'Courier New'){throw '固定字体被主题覆盖'}
        $image=Join-Path $result.work 'PowerPoint 主题字体重开.png'
        $doc.Slides.Item(1).Export($image,'PNG',1280,$height)
        [pscustomobject]@{work=$result.work; major=$major; minor=$minor; powerPoint=$image}|ConvertTo-Json -Depth 5 -Compress
        return
    }
    if($Palette){
        if($doc.Slides.Count -ne 2){throw '幻灯片页数发生变化'}
        foreach($page in $doc.Slides){
            $rectangle=$page.Shapes.Item(1)
            if($rectangle.Fill.ForeColor.RGB -ne 0x2266CC -or $rectangle.Fill.ForeColor.ObjectThemeColor -ne 5){throw '共享填充颜色或主题绑定不一致'}
            if($rectangle.Line.ForeColor.RGB -ne 0x779933 -or $rectangle.Line.ForeColor.ObjectThemeColor -ne 8){throw '共享描边颜色或主题绑定不一致'}
            if($page.Shapes.Item(2).Fill.ForeColor.RGB -ne 0x6BA255){throw '显式 RGB 颜色发生变化'}
        }
        $doc.Slides.Item(1).Export((Join-Path $result.work 'PowerPoint 重开.png'),'PNG',1280,$height)
        $result | ConvertTo-Json -Depth 5 -Compress
        return
    }
    $shapes=$doc.Slides.Item(1).Shapes
    $rectangle=$shapes.Item(1)
    $ellipse=$shapes.Item(2)
    $line=$shapes.Item(3)
    if($rectangle.Fill.ForeColor.RGB -ne 0xC47244 -or [Math]::Abs($rectangle.Fill.Transparency-0.3) -gt 0.006){throw '主题填充或改动的透明度不匹配'}
    if($ellipse.Fill.ForeColor.RGB -ne 0x6BA255 -or $ellipse.Line.ForeColor.RGB -ne 0x512C17){throw '替换填充主题影响了继承的描边'}
    if($line.Line.ForeColor.RGB -ne 0xA5A5A5 -or [Math]::Abs($line.Line.Weight-0.5) -gt 0.01 -or $line.Line.EndArrowheadStyle -ne 2){throw '改箭头影响了连线颜色或宽度'}
    if($rectangle.Fill.ForeColor.ObjectThemeColor -ne 5){throw 'PPTX 丢失了主题绑定'}
    [pscustomobject]@{
        format=$extension
        pixels=$result.pixels
        screenshot=Join-Path $result.work '主题继承与 PowerPoint 对照.png'
    }|ConvertTo-Json -Depth 5 -Compress
} finally {$doc.Close()}
