param([Parameter(Mandatory)][ValidateSet("standard","full-offline")][string]$Edition,
[Parameter(Mandatory)][string]$Output,
[string]$Model,[string]$Sherpa,[switch]$Prepared)
$ErrorActionPreference="Stop"
$full=$Edition -eq "full-offline"
$env:VITE_FULL_OFFLINE=if($full){"1"}else{"0"}
$flags=@("build","--bundles","nsis")
if($full){
& ./voice-input/stage.ps1 -Model $Model -Sherpa $Sherpa
$flags+=@("--features","full-offline","--config","src-tauri/tauri.full-offline.conf.json")
}
if($Prepared){
& ./node_modules/.bin/vite.cmd build
if($LASTEXITCODE){throw "frontend failed"}
$flags+=@("--config","voice-input/prepared.json")
}
& ./node_modules/.bin/tauri.cmd @flags
if($LASTEXITCODE){throw "bundle failed"}
$target=if($env:CARGO_TARGET_DIR){$env:CARGO_TARGET_DIR}else{"src-tauri/target"}
$release=Join-Path $target "release"
$stage=Join-Path $Output "$Edition-$([guid]::NewGuid())"
New-Item -ItemType Directory $stage -Force | Out-Null
$version=(Get-Content src-tauri/tauri.conf.json -Raw|ConvertFrom-Json).version
$stem="AAW-Desktop-$version-windows-x64"
if($full){$stem+="-full-offline"}
Copy-Item "$release/desktop.exe" $stage
foreach($name in "workflow-engine","presentation","ops-sidecar","agent-browser"){
$dir=switch($name){"presentation"{"prototypes/presentation"} "workflow-engine"{"workflow-engine-rs"} default{$name}}
Copy-Item "$dir/dist" "$stage/$name" -Recurse
}
if($full){Copy-Item "voice-input/dist" "$stage/voice-input" -Recurse}
$installer=Get-ChildItem "$release/bundle/nsis/*setup.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Copy-Item -LiteralPath $installer.FullName -Destination "$Output/$stem-setup.exe"
Compress-Archive -Path "$stage/*" -DestinationPath "$Output/$stem-portable.zip" -Force
Get-FileHash "$Output/$stem-*" | Format-List
