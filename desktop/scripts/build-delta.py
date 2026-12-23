"""从 Tauri 渲染后的同一份 NSIS 脚本构建增量安装器。"""

import hashlib
import json
import re
import subprocess
import sys
from pathlib import Path

script, compiler = map(Path, sys.argv[1:])
files = {}
names = [
    r"senseready\model.int8.onnx",
    r"senseready\tokens.txt",
    "onnxruntime.dll",
    "sherpa-onnx-c-api.dll",
]


def exclude(match):
    name, source = match.groups()
    if name not in names:
        return match.group()
    if name in files:
        raise ValueError(name)
    path = Path(source.replace("$$", "$"))
    with path.open("rb") as stream:
        files[name] = {
            "file_name": path.name,
            "size": path.stat().st_size,
            "sha256": hashlib.file_digest(stream, "sha256").hexdigest(),
        }
    return ""


source = script.read_text(encoding="utf-8-sig")
# Count uncompressed installed files before excluding reusable assets.
sources = re.findall(r'(?m)^\s*File /a "/oname=[^"]+" "([^"]+)"', source)
main = re.search(r'(?m)^!define MAINBINARYSRCPATH "([^"]+)"', source)
if main:
    sources.append(main[1])
unpacked = sum(Path(name.replace("$$", "$")).stat().st_size for name in sources)
source = re.sub(r'File /a "/oname=voice-input\\([^"]+)" "([^"]+)"', exclude, source)
if set(files) != set(names):
    raise ValueError(f"语音资源集合不完整 {list(files)}")
for old, new in [
    ('SetCompressor /SOLID "lzma"', "SetCompressor lzma"),
    ("SetCompressorDictSize 64", "SetCompressorDictSize 8"),
    ('OutFile "${OUTFILE}"', 'OutFile "delta.exe"'),
]:
    if source.count(old) != 1:
        raise ValueError(old)
    source = source.replace(old, new)

guard = r"""
$ErrorActionPreference = 'Stop'
$root = $env:AAW_INSTALL_ROOT
function VerifyFile($name, $digest) {
    $file = Join-Path $root $name
    $item = Get-Item -LiteralPath $file
    while ($item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { exit 1 }
        if ($item -is [IO.FileInfo]) { $item = $item.Directory } else { $item = $item.Parent }
    }
    $stream = [IO.File]::OpenRead($file)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        if ([BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') -ne $digest) { exit 1 }
    } finally { $stream.Dispose(); $sha.Dispose() }
}
"""
for name, record in files.items():
    guard += "VerifyFile 'voice-input\\{}' '{}'\n".format(name, record["sha256"])
root = script.parent
(root / "verify-resources.ps1").write_text(guard, encoding="utf-8-sig")
section = "\nSection Install\n"
if source.count(section) != 1:
    raise ValueError(section)
source = source.replace(
    section,
    section
    + r"""
  StrCmp $UpdateMode 1 0 rejectedDelta
  IfFileExists "$INSTDIR\desktop.exe" 0 rejectedDelta
  InitPluginsDir
  File "/oname=$PLUGINSDIR\verify-resources.ps1" "verify-resources.ps1"
  System::Call 'kernel32::SetEnvironmentVariableW(w "AAW_INSTALL_ROOT", w "$INSTDIR") i.r0'
  StrCmp $0 1 0 rejectedDelta
  nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\verify-resources.ps1"'
  Pop $0
  Pop $1
  StrCmp $0 0 acceptedDelta
  rejectedDelta:
  MessageBox MB_OK|MB_ICONSTOP "请使用 Desktop 内置更新或下载正式完整安装包。" /SD IDOK
  SetErrorLevel 2
  Abort
  acceptedDelta:
""",
)
(root / "delta.nsi").write_text(source, encoding="utf-8-sig")
subprocess.run([compiler, "/V2", "/DAAW_DELTA", "delta.nsi"], cwd=root, check=True)
(root / "delta-resources.json").write_text(
    json.dumps(list(files.values())), encoding="utf8"
)

(root / "install-size.json").write_text(json.dumps(unpacked), encoding="ascii")
