"""从 Tauri 渲染后的同一份 NSIS 脚本构建增量安装器。"""

import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

from delta_verifier import prepare_verifier

script, compiler = map(Path, sys.argv[1:])
files = {}
names = [
    r"tinyasr\zh.tzf",
    r"tinyasr\silero_vad.onnx",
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
if snapshot := os.environ.get("AAW_DELTA_DESKTOP"):
    if not main or Path(snapshot).name != "desktop.exe":
        raise ValueError("Expected the rendered Desktop executable")
    original = Path(main[1].replace("$$", "$"))
    if original.resolve() != (script.parent / "../../desktop.exe").resolve():
        raise ValueError("Unexpected NSIS Desktop input")
    source = source[:main.start(1)] + snapshot.replace("$", "$$") + source[main.end(1):]
    sources.append(snapshot.replace("$", "$$"))
elif main:
    sources.append(main[1])
unpacked = sum(Path(name.replace("$$", "$")).stat().st_size for name in sources)
source = re.sub(r'File /a "/oname=voice-input\\([^"]+)" "([^"]+)"', exclude, source)
if set(files) != set(names):
    raise ValueError(f"语音资源集合不完整 {list(files)}")
for old, new in [
    ('SetCompressor /SOLID "lzma"', "SetCompressor lzma"),
    ("SetCompressorDictSize 16", "SetCompressorDictSize 8"),
    ('OutFile "${OUTFILE}"', 'OutFile "delta.exe"'),
]:
    if source.count(old) != 1:
        raise ValueError(old)
    source = source.replace(old, new)

root = script.parent.resolve()
manifest = root / "delta-assets.rs"
manifest.write_text(
    "[\n"
    + "".join(
        f'    ({json.dumps(name)}, {files[name]["size"]}, "{files[name]["sha256"]}"),\n'
        for name in names
    )
    + "]\n",
    encoding="utf8",
)
prepare_verifier(manifest, root / "verify-target", os.environ.get("AAW_DELTA_VERIFIER_CACHE"))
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
  ClearErrors
  File "/oname=$PLUGINSDIR\verify-resources.exe" "verify-target\release\verify-resources.exe"
  IfErrors rejectedDelta
  ExecWait '"$PLUGINSDIR\verify-resources.exe" "$INSTDIR\voice-input"' $0
  IfErrors rejectedDelta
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
