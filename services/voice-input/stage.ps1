param([Parameter(Mandatory)][string]$Model)
$ErrorActionPreference = 'Stop'
$target = Join-Path $PSScriptRoot 'dist'
$assets = Get-Content "$PSScriptRoot/bundled.json" -Raw | ConvertFrom-Json -AsHashtable
foreach ($name in $assets.Keys) {
    $source = Join-Path $Model (Split-Path $name -Leaf)
    if ((Get-FileHash -LiteralPath $source).Hash -ne $assets[$name]) { throw "语音资源摘要不符 $name" }
}
cargo build --manifest-path "$PSScriptRoot/Cargo.toml" --locked --release --target-dir "$PSScriptRoot/target"
if ($LASTEXITCODE) { throw '语音引擎构建失败' }
New-Item -ItemType Directory "$target/tinyasr" -Force | Out-Null
foreach ($name in $assets.Keys) {
    Copy-Item -LiteralPath (Join-Path $Model (Split-Path $name -Leaf)) -Destination "$target/$name" -Force
}
Copy-Item "$PSScriptRoot/target/release/aaw-voice.exe" $target -Force
Copy-Item "$PSScriptRoot/LICENSE.*" $target -Force
& "$PSScriptRoot/check-dist.ps1" -Record
