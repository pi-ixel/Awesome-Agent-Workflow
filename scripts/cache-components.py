import hashlib
import json
import sys
import subprocess as sp
from pathlib import Path

root = Path(__file__).resolve().parents[1] / "out"
root.mkdir(exist_ok=True)
nsis = Path(sys.argv[1])


def digest(f):
    with open(f, "rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


voice = root.parent / "services/voice-input"
assets = json.loads((voice / "bundled.json").read_text())
lines = [
    "Unicode true",
    "RequestExecutionLevel user",
    "SilentInstall silent",
    "SetCompressor /SOLID lzma",
    "SetCompressorDictSize 16",
    'Name "AAW speech resources"',
    'OutFile "components.exe"',
    "Section",
    'SetOutPath "$INSTDIR"',
    'CreateDirectory "$INSTDIR\\tinyasr"',
]
files = [
    "services/voice-input/dist/aaw-voice.exe",
    "services/workflow-engine/dist/workflow_service.exe",
    "services/presentation/dist/aaw-slides.exe",
    "services/workflow-engine/dist/question-tracker.exe",
]
for path in files:
    f = root.parent / path
    lines.append(f"; {digest(f)}")
    lines.append(f'File "{f}"')
for name, h in assets.items():
    f = voice / "dist" / name
    if digest(f) != h:
        raise ValueError(name)
    lines.append(f'File "/oname={Path(name)}" "{f}"')
lines += ["IfErrors 0 +2", "SetErrorLevel 2", "SectionEnd"]
script = root / "components.nsi"
script.write_text("\n".join(lines), encoding="utf-8-sig")
key = digest(script) + digest(nsis)
binary = root / "components.exe"
receipt = root / "components.cache"
if not (
    binary.exists() and receipt.exists() and receipt.read_text() == key + digest(binary)
):
    sp.run([nsis, "/V2", script], cwd=root, check=True)
    receipt.write_text(key + digest(binary))
    print("Built component cache", binary.stat().st_size)
else:
    print("Verified component cache", binary.stat().st_size)
