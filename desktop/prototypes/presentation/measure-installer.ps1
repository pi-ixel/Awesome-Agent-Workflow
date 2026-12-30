param(
    [Parameter(Mandatory)][string]$NsisDirectory,
    [Parameter(Mandatory)][string]$MakeNsis,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$SlidesBinary = (Join-Path $PSScriptRoot 'target/release/aaw-slides.exe'),
    [ValidateSet(8,16,32,64)][int]$LzmaDictionaryMiB
)
$ErrorActionPreference = 'Stop'
$template = Get-Content (Join-Path $NsisDirectory 'installer.nsi') -Raw -Encoding utf8
$binary = (Resolve-Path -LiteralPath $SlidesBinary).Path
$install = '  ; Copy resources'
$uninstall = '  ; Delete resources'
$outFile = '!define OUTFILE "nsis-output.exe"'
foreach ($needle in @($install,$uninstall,$outFile)) {
    if ($template.Split($needle, [StringSplitOptions]::None).Length -ne 2) {
        throw "打包模板与预期不一致：$needle"
    }
}
if ($PSBoundParameters.ContainsKey('LzmaDictionaryMiB')) {
    $compressor = '  SetCompressor /SOLID "lzma"'
    $dictionary = [regex]'(?im)^(?<prefix>[ \t]*SetCompressorDictSize[ \t]+)\d+(?=[ \t\r]*$)'
    $count = $dictionary.Matches($template).Count
    if ($template.Split($compressor, [StringSplitOptions]::None).Length -ne 2 -or $count -gt 1) {
        throw '此模板未使用可比较的 LZMA 固实压缩'
    }
    if ($count -eq 1) {
        $template = $dictionary.Replace($template, [Text.RegularExpressions.MatchEvaluator]{
            param($match)
            $match.Groups['prefix'].Value + $LzmaDictionaryMiB
        }, 1)
    } else {
        $template = $template.Replace($compressor,
            ($compressor + [Environment]::NewLine + "  SetCompressorDictSize $LzmaDictionaryMiB"))
    }
}
$fileLine = [regex]'(?im)^[ \t]*File(?: /a)? "/oname=presentation[/\\]+aaw-slides\.exe" "[^"\r\n]+"[ \t]*(?:\r?\n|$)'
$deleteLine = [regex]'(?im)^[ \t]*Delete "\$INSTDIR[/\\]+presentation[/\\]+aaw-slides\.exe"[ \t]*(?:\r?\n|$)'
$file = '  File /a "/oname=presentation\aaw-slides.exe" "' + $binary + '"'
$delete = '  Delete "$INSTDIR\presentation\aaw-slides.exe"'
$fileCount = $fileLine.Matches($template).Count
$deleteCount = $deleteLine.Matches($template).Count
if ($fileCount -eq 1 -and $deleteCount -eq 1) {
    $withSlides = $fileLine.Replace($template, [Text.RegularExpressions.MatchEvaluator]{ param($match) $file + [Environment]::NewLine }, 1)
    $baseline = $deleteLine.Replace($fileLine.Replace($template, ''), '')
} elseif ($fileCount -eq 0 -and $deleteCount -eq 0 -and $template -notmatch 'aaw-slides\.exe') {
    $withSlides = $template.Replace($install, ($install + [Environment]::NewLine +
        '  CreateDirectory "$INSTDIR\presentation"' + [Environment]::NewLine + $file))
    $withSlides = $withSlides.Replace($uninstall, ($uninstall + [Environment]::NewLine + $delete +
        [Environment]::NewLine + '  RMDir "$INSTDIR\presentation"'))
    $baseline = $template
} else {
    throw '安装模板中的 PPTX 资源缺失、重复或位置不正确'
}
if ($baseline -match 'aaw-slides\.exe') {
    throw '基线安装模板仍包含 PPTX 编辑器'
}
$dest = (New-Item $OutputDirectory -ItemType Directory -Force).FullName
$variants = [ordered]@{ 'baseline' = $baseline; 'with-slides' = $withSlides }
foreach ($variant in $variants.GetEnumerator()) {
    $name = $variant.Key
    $out = Join-Path $dest "$name.exe"
    if (Test-Path -LiteralPath $out) { throw "输出已存在：$out" }
    $script = $variant.Value.Replace($outFile, ('!define OUTFILE "' + $out + '"'))
    $scriptPath = Join-Path $dest "$name.nsi"
    [IO.File]::WriteAllText($scriptPath,$script)
    Push-Location $NsisDirectory
    try {
        & $MakeNsis /NOCD /V2 /INPUTCHARSET UTF8 $scriptPath
        if ($LASTEXITCODE) { throw "NSIS 编译失败 $LASTEXITCODE" }
    } finally { Pop-Location }
    Get-Item $out | Select-Object Name,Length
}
$packed = Get-Item (Join-Path $dest 'with-slides.exe')
if ($packed.Length -gt 20MB) {
    throw "安装包为 $($packed.Length) 字节，超过 20 MiB 上限 $(20MB) 字节"
}
