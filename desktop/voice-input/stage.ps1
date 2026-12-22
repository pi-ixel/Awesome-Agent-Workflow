param([Parameter(Mandatory)][string]$Model,[Parameter(Mandatory)][string]$Sherpa)
$ErrorActionPreference="Stop"
$env:SHERPA_ROOT=(Resolve-Path $Sherpa).Path
$target=Join-Path $PSScriptRoot "dist"
New-Item -ItemType Directory "$target/senseready" -Force | Out-Null
function Copy-VerifiedVoiceAsset($file,$digest,$destination){
if((Get-FileHash -LiteralPath $file).Hash -ne $digest){throw "Unexpected file digest $file"}
Copy-Item -LiteralPath $file -Destination $destination -Force
}
Copy-VerifiedVoiceAsset "$Model/model.int8.onnx" C71F0CE00BEC95B07744E116345E33D8CBBE08CEF896382CF907BF4B51A2CD51 "$target/senseready"
Copy-VerifiedVoiceAsset "$Model/tokens.txt" F449EB28DC567533D7FA59BE34E2ABCA8784F771850C78A47FB731A31429A1DC "$target/senseready"
Copy-VerifiedVoiceAsset "$Sherpa/lib/onnxruntime.dll" 7F66F939A881BAF4F46A2216496798EDF4A1429878B646D12674AA62F27D8A25 $target
Copy-VerifiedVoiceAsset "$Sherpa/lib/sherpa-onnx-c-api.dll" ED3560D8ABD22766F97C873C00E51701FA92BE2A2B9A20646E21A8CDE681FB6A $target
cargo build --manifest-path "$PSScriptRoot/Cargo.toml" --locked --release --target-dir "$PSScriptRoot/target"
if($LASTEXITCODE){throw "Voice build failed"}
Copy-Item "$PSScriptRoot/target/release/aaw-voice.exe" $target

Copy-Item "$PSScriptRoot/LICENSE.pinyin" $target
