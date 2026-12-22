param([Parameter(Mandatory)][string]$Output,
[Parameter(Mandatory)][string]$Model,
[Parameter(Mandatory)][string]$Sherpa,
[switch]$Prepared)
$ErrorActionPreference="Stop"
$env:VITE_FULL_OFFLINE="1"
New-Item -ItemType Directory -Path $Output -Force | Out-Null
& ./voice-input/stage.ps1 -Model $Model -Sherpa $Sherpa
$flags=@("build","--bundles","nsis","--features","full-offline","--config","src-tauri/tauri.full-offline.conf.json")
if($Prepared){
& ./node_modules/.bin/vite.cmd build
if($LASTEXITCODE){throw "frontend failed"}
$flags+=@("--config","voice-input/prepared.json")
}
& ./node_modules/.bin/tauri.cmd @flags
if($LASTEXITCODE){throw "bundle failed"}
$target=if($env:CARGO_TARGET_DIR){$env:CARGO_TARGET_DIR}else{"src-tauri/target"}
$release=Join-Path $target "release"
$version=(Get-Content src-tauri/tauri.conf.json -Raw|ConvertFrom-Json).version
$stem="AAW-Desktop-$version-windows-x64"
$installer=Get-ChildItem "$release/bundle/nsis/*setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Copy-Item -LiteralPath $installer.FullName -Destination "$Output/$stem-setup.exe"
