# 使用 Windows 自带中文语音在本机生成独立指令，不读取麦克风。
param([ValidateSet("independent", "commands", "holdout")][string]$Suite = "independent", [string]$Executable = "$PSScriptRoot/../dist/aaw-voice.exe")
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot "../target/$Suite"
New-Item -ItemType Directory -Force $root | Out-Null
$voice = New-Object -ComObject SAPI.SpVoice
$voices = $voice.GetVoices('Language=804')
if (!$voices.Count) { throw '需要安装 Windows 简体中文语音' }
$voice.Voice = $voices.Item(0)
Write-Output ($voice.Voice.GetDescription())
$i = 0
foreach ($line in Get-Content "$PSScriptRoot/$Suite.txt" -Encoding utf8) {
    $file = New-Object -ComObject SAPI.SpFileStream
    $file.Format.Type = 18
    $file.Open((Join-Path $root "$i.wav"), 3, $false)
    try {
        $voice.AudioOutputStream = $file
        [void]$voice.Speak($line.Split('|')[0])
    } finally {
        $file.Close()
    }
    $i++
}
python -X utf8 "$PSScriptRoot/measure.py" $Executable $root "--$Suite"
if ($LASTEXITCODE) { throw '独立指令回放未通过' }
