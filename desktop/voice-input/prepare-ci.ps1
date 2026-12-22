param([Parameter(Mandatory)][string]$Cache)
$ErrorActionPreference = "Stop"
$folder = Join-Path $Cache "C71F0CE00BEC95B07744E116345E33D8CBBE08CEF896382CF907BF4B51A2CD51"
New-Item -ItemType Directory $folder -Force | Out-Null
foreach ($file in "model.int8.onnx","tokens.txt") {
    $path = Join-Path $folder $file
    if (!(Test-Path -LiteralPath $path)) {
        $url = "https://huggingface.co/csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-2024-07-17/resolve/main/$file"
        curl.exe --fail --location --retry 3 --max-time 300 -o "$path.partial" $url
        if ($LASTEXITCODE) { throw "Cannot download $file" }
        Move-Item -LiteralPath "$path.partial" -Destination $path
    }
}
python -m pip install --only-binary=:all: sherpa-onnx-core==2.0.4 psutil
if ($LASTEXITCODE) { throw "Cannot prepare native libraries" }
$env:SHERPA_ROOT = python -c "import sysconfig,pathlib;print(pathlib.Path(sysconfig.get_paths()['purelib'])/'sherpa_onnx')"
$env:VOICE_FIXTURES = Join-Path $PSScriptRoot 'tests/fixtures'
$env:VOICE_MODEL = $folder
$env:PYTHONUTF8 = "1"
& "$PSScriptRoot/stage.ps1" -Model $folder -Sherpa $env:SHERPA_ROOT
$env:PATH = "$PSScriptRoot/dist;$env:PATH"
