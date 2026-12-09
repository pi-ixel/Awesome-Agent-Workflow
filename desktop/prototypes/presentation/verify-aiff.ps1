param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$dir = (New-Item -ItemType Directory -Path $OutputDirectory).FullName
$sample = Join-Path $dir 'AIFF 音频.pptx'
@'
import math
import struct
import sys
from pathlib import Path

work = Path(sys.argv[1])
def chunk(tag, body):
    return tag + struct.pack(">I", len(body)) + body + bytes(len(body) % 2)

def pcm(name, frames, little_endian):
    rate = 24000
    samples = [-32768, -200, 2048, 32767] + [
        int(1200 * math.sin(i * 440 * math.tau / rate)) for i in range(frames - 4)
    ]
    samples = struct.pack(("<" if little_endian else ">") + str(frames) + "h", *samples)
    common = struct.pack(">HIHHQ", 1, frames, 16, 16446 - 49, rate << 49)
    sound = chunk(b"SSND", struct.pack(">II", 2, 0) + b"\x00\x00" + samples)
    if little_endian:
        version = chunk(b"FVER", struct.pack(">I", 0xA2805140))
        common += b"sowt\x00\x00"
        payload = b"AIFC" + version + chunk(b"COMM", common) + sound
    else:
        payload = b"AIFF" + chunk(b"COMM", common) + sound
    (work / name).write_bytes(chunk(b"FORM", payload))

pcm("sample.aiff", 48000, False)
pcm("sample.aifc", 60000, True)
(work / "bad.aiff").write_bytes((work / "sample.aiff").read_bytes()[:-7])
'@ | python - $dir
if ($LASTEXITCODE) { throw '无法生成 AIFF 验收样本' }
$app = New-Object -ComObject PowerPoint.Application
$deck = $app.Presentations.Add(0)
try {
    $null = $deck.Slides.Add(1, 12)
    $deck.SaveAs($sample, 24)
} finally { $deck.Close() }
$initial = (Get-FileHash -LiteralPath $sample).Hash
$edge = Join-Path ${env:ProgramFiles(x86)} 'Microsoft/Edge/Application/msedge.exe'
$result = node (Join-Path $PSScriptRoot 'verify-ui.cjs') $sample $dir $edge 'media-aiff'
if ($LASTEXITCODE) { throw 'AIFF 画布验收失败' }
if ((Get-FileHash -LiteralPath $sample).Hash -ne $initial) { throw '验收原件被修改' }
$result = $result | ConvertFrom-Json
$zip = [IO.Compression.ZipFile]::OpenRead($result.saved)
try {
    foreach ($extension in 'aiff','aifc') {
        $entries = @($zip.Entries | Where-Object { $_.FullName -like "ppt/media/*.$extension" })
        if ($entries.Count -ne 1) { throw "PPTX 没有保留唯一的 $extension 部件" }
        $stream = $entries[0].Open()
        try { $actual = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($stream)) }
        finally { $stream.Dispose() }
        if ($actual -ne (Get-FileHash -LiteralPath (Join-Path $dir "sample.$extension")).Hash) {
            throw "PPTX 内嵌 $extension 与原始字节不符"
        }
    }
} finally { $zip.Dispose() }
$deck = $app.Presentations.Open($result.saved, -1, 0, 0)
try {
    $shapes = $deck.Slides.Item(1).Shapes
    if ($shapes.Count -ne 2 -or $shapes.Item(1).MediaType -ne 2 -or $shapes.Item(2).MediaType -ne 2) {
        throw 'PowerPoint 重开的音频对象不符'
    }
    $result | Add-Member -NotePropertyName powerPointLengths -NotePropertyValue @(
        $shapes.Item(1).MediaFormat.Length, $shapes.Item(2).MediaFormat.Length
    )
} finally { $deck.Close() }
$result | ConvertTo-Json -Depth 4 -Compress
