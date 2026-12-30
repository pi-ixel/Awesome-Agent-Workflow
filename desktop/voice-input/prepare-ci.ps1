param([Parameter(Mandatory)][string]$Cache)
$ErrorActionPreference = 'Stop'
$folder = Join-Path $Cache 'tinyasr-zh'
New-Item -ItemType Directory $folder -Force | Out-Null
function Get-VoiceFile($url, $name, $digest) {
    $path = Join-Path $folder $name
    if ((Test-Path $path) -and (Get-FileHash $path).Hash -eq $digest) { return }
    curl.exe --fail --location --retry 3 --max-time 300 -o "$path.partial" $url
    if ($LASTEXITCODE -or (Get-FileHash "$path.partial").Hash -ne $digest) { throw "语音下载校验失败 $name" }
    Move-Item -LiteralPath "$path.partial" -Destination $path -Force
}
$assets = Get-Content "$PSScriptRoot/bundled.json" -Raw | ConvertFrom-Json -AsHashtable
Get-VoiceFile 'https://huggingface.co/TelegramMessenger/TinyASR/resolve/main/models/zh.tzf.gz' 'zh.tzf.gz' '533cd1ccf30fc6f4e0308dfa81f80f0323bacc51a927c1850a24e7a8e176bb59'
Get-VoiceFile 'https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx' 'silero_vad.onnx' $assets['tinyasr/silero_vad.onnx']
python -c "import gzip,pathlib,sys; p=pathlib.Path(sys.argv[1]); (p/'zh.tzf').write_bytes(gzip.open(p/'zh.tzf.gz').read())" $folder
if ($LASTEXITCODE) { throw '中文模型解压失败' }
python -m pip install --only-binary=:all: psutil
if ($LASTEXITCODE) { throw '测量依赖安装失败' }
$env:VOICE_FIXTURES = Join-Path $PSScriptRoot 'tests/fixtures'
$env:VOICE_MODEL = $folder
$env:PYTHONUTF8 = '1'
& "$PSScriptRoot/stage.ps1" -Model $folder
