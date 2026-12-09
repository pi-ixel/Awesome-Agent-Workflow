param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$file=Join-Path $dir '页码与页脚.pptx'
$app=New-Object -ComObject PowerPoint.Application
$source=$app.Presentations.Add(0)
try {
    $source.PageSetup.FirstSlideNumber=7
    $height=[int][Math]::Round(1280*$source.PageSetup.SlideHeight/$source.PageSetup.SlideWidth)
    foreach($index in 1..4){
        $slide=$source.Slides.Add($index,2)
        $slide.Shapes.Title.TextFrame.TextRange.Text="Slide $index"
        if($index -eq 4){continue}
        $footer=$slide.HeadersFooters.Footer
        $footer.Visible=-1
        $footer.Text="Footer $index"
        $date=$slide.HeadersFooters.DateAndTime
        $date.Visible=-1
        $date.UseFormat=0
        $date.Text='2026-12-02'
        $slide.HeadersFooters.SlideNumber.Visible=-1
        $slide.Export((Join-Path $dir "reference-$index.png"),'PNG',1280,$height)
    }
    $source.SaveAs($file,24)
} finally {$source.Close()}

$hash=(Get-FileHash -LiteralPath $file).Hash
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $file $dir $edge slide-fields
if($LASTEXITCODE){throw '页码与页脚交互验收失败'}
if((Get-FileHash -LiteralPath $file).Hash -ne $hash){throw '原件发生了变化'}
$result=$result|ConvertFrom-Json
$edited=Join-Path $result.work (Split-Path -Leaf $file)
$native=$app.Presentations.Open($edited,-1,0,0)
try {
    $footers=@('Footer 2','Reviewed footer','Footer 1','Footer 3','Inserted footer')
    $titles=@('Slide 2','Slide 1','Slide 1','Slide 3','Slide 4')
    if($native.Slides.Count -ne 5 -or $native.PageSetup.FirstSlideNumber -ne 7){
        throw 'PowerPoint 重开的页数或起始编号不匹配'
    }
    foreach($i in 1..5){
        $slide=$native.Slides.Item($i)
        $date=if($i -eq 5){'2027-01-01'}else{'2026-12-02'}
        if($slide.SlideNumber -ne (6+$i) -or
           $slide.Shapes.Title.TextFrame.TextRange.Text -ne $titles[$i-1] -or
           $slide.HeadersFooters.SlideNumber.Visible -ne -1 -or
           $slide.HeadersFooters.Footer.Visible -ne -1 -or
           $slide.HeadersFooters.DateAndTime.Visible -ne -1 -or
           $slide.HeadersFooters.Footer.Text -ne $footers[$i-1] -or
           $slide.HeadersFooters.DateAndTime.Text -ne $date){
            throw "PowerPoint 重开的第 $i 页字段不匹配"
        }
    }
    $powerPoint=Join-Path $result.work 'PowerPoint重开第5页.png'
    $native.Slides.Item(5).Export($powerPoint,'PNG',1280,$height)
} finally {$native.Close()}
@{work=$result.work;powerPoint=$powerPoint}|ConvertTo-Json -Compress
