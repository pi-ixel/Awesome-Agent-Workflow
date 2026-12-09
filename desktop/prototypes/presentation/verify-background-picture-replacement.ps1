param([Parameter(Mandatory)][string]$OutputDirectory,[switch]$AlphaReplacement)
$ErrorActionPreference='Stop'
$dir=(New-Item -ItemType Directory -Path $OutputDirectory).FullName
$name=if($AlphaReplacement){'图片背景不透明度替换.pptx'}else{'图片背景颜色替换.pptx'}
$source=Join-Path $dir $name
$picture=Join-Path $dir '原图.png'
Add-Type -AssemblyName System.Drawing
$bitmap=[Drawing.Bitmap]::new(240,120,[Drawing.Imaging.PixelFormat]::Format32bppArgb)
$graphics=[Drawing.Graphics]::FromImage($bitmap)
try {
    $colors=@('#E61E46','#28B844','#124EDC')
    $alphas=@(255,180,80,0)
    for($row=0;$row -lt $colors.Count;$row++){
        for($column=0;$column -lt $alphas.Count;$column++){
            $rgb=[Drawing.ColorTranslator]::FromHtml($colors[$row])
            $color=[Drawing.Color]::FromArgb($alphas[$column],$rgb)
            $brush=[Drawing.SolidBrush]::new($color)
            try {$graphics.FillRectangle($brush,60*$column,40*$row,60,40)} finally {$brush.Dispose()}
        }
    }
    $bitmap.Save($picture,[Drawing.Imaging.ImageFormat]::Png)
} finally {$graphics.Dispose();$bitmap.Dispose()}
$app=New-Object -ComObject PowerPoint.Application
$deck=$app.Presentations.Add(0)
try {
    $deck.PageSetup.SlideWidth=960
    $deck.PageSetup.SlideHeight=540
    $page=$deck.Slides.Add(1,12)
    $page.FollowMasterBackground=0
    $page.Background.Fill.UserPicture($picture)
    $deck.SaveAs($source,24)
} finally {$deck.Close()}
$zip=[IO.Compression.ZipFile]::Open($source,[IO.Compression.ZipArchiveMode]::Update)
try {
    $entry=$zip.GetEntry('ppt/slides/slide1.xml')
    $reader=[IO.StreamReader]::new($entry.Open())
    try {$xml=$reader.ReadToEnd()} finally {$reader.Dispose()}
    $pattern='(<a:blip\b[^>]*?)(?:\s*/>|>(?:.*?)</a:blip>)'
    if(![regex]::IsMatch($xml,$pattern)){throw '背景图片缺少原生关系'}
    $node=if($AlphaReplacement){
        '<a:alphaModFix amt="60000"/><a:alphaRepl a="40000"/><a:alphaModFix amt="60000"/>'
    }else{
        '<a:clrRepl><a:srgbClr val="AB6D39"><a:alpha val="50000"/></a:srgbClr></a:clrRepl>'
    }
    $xml=[regex]::Replace($xml,$pattern,('$1>'+$node+'</a:blip>'))
    $bytes=[Text.Encoding]::UTF8.GetBytes($xml)
    $stream=$entry.Open()
    try {$stream.SetLength(0);$stream.Write($bytes,0,$bytes.Length)} finally {$stream.Dispose()}
} finally {$zip.Dispose()}
$deck=$app.Presentations.Open($source,-1,0,0)
try {
    $deck.Slides.Item(1).Export((Join-Path $dir 'reference-1.png'),'PNG',960,540)
} finally {$deck.Close()}
$edge=Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$mode=if($AlphaReplacement){'background-picture-alpha-replacement'}else{'background-picture-replacement-color'}
$result=node (Join-Path $PSScriptRoot 'verify-ui.cjs') $source $dir $edge $mode
if($LASTEXITCODE){throw '背景图片替换验收失败'}
$result=$result|ConvertFrom-Json
$deck=$app.Presentations.Open($result.sample,-1,0,0)
try {
    $export=Join-Path $dir '保存后 PowerPoint.png'
    $deck.Slides.Item(1).Export($export,'PNG',960,540)
    $bitmap=[Drawing.Bitmap]::new($export)
    try {
        $first=$bitmap.GetPixel(120,90)
        $third=$bitmap.GetPixel(600,90)
        $last=$bitmap.GetPixel(840,90)
        if($AlphaReplacement){
            if([Math]::Abs([int]$last.R-156) -gt 2 -or $last.R -ne $last.G -or $last.R -ne $last.B -or
                $first.R -lt 243 -or [Math]::Abs([int]$first.G-[int]$third.G) -gt 3){
                throw '保存后的替换不透明度或前后调制顺序与 PowerPoint 不一致'
            }
        }elseif($first.ToArgb() -ne [Drawing.ColorTranslator]::FromHtml('#36B299').ToArgb() -or
            $third.R -le $first.R -or $last.ToArgb() -ne [Drawing.Color]::White.ToArgb()){
            throw '保存后的替换颜色或源图透明度与 PowerPoint 不一致'
        }
    } finally {$bitmap.Dispose()}
} finally {$deck.Close()}
$result|ConvertTo-Json -Compress
