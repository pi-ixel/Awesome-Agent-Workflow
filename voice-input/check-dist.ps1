param(
    [string]$Dist = (Join-Path $PSScriptRoot 'dist'),
    [string]$Receipt = (Join-Path $PSScriptRoot 'target/engine.sha256'),
    [switch]$Record
)

$ErrorActionPreference = 'Stop'
$assets = Get-Content -LiteralPath "$PSScriptRoot/bundled.json" -Raw | ConvertFrom-Json -AsHashtable
foreach ($notice in "LICENSE.pinyin","LICENSE.tinyasr","LICENSE.silero") {
    $assets[$notice] = (Get-FileHash -LiteralPath "$PSScriptRoot/$notice").Hash
}
$root = (Resolve-Path -LiteralPath $Dist).Path
$files = @(Get-ChildItem -LiteralPath $root -Recurse -File -Force)
if ($files.Count -ne ($assets.Count + 1)) { throw '语音资源数量不符' }
foreach ($name in $assets.Keys) {
    $path = Join-Path $root $name
    if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $assets[$name]) {
        throw "语音资源摘要不符：$name"
    }
}
$engine = Get-Item -LiteralPath (Join-Path $root 'aaw-voice.exe')
if ($engine.PSIsContainer -or $engine.Length -eq 0) { throw '语音引擎为空' }
$hash = (Get-FileHash -LiteralPath $engine.FullName -Algorithm SHA256).Hash
if ($Record) {
    Set-Content -LiteralPath $Receipt -Value $hash -Encoding ascii -NoNewline
} elseif ((Get-Content -LiteralPath $Receipt -Raw) -ne $hash) {
    throw '语音引擎缓存摘要不符'
}
