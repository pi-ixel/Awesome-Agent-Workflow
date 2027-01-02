"""Exercise the actual NSIS file section with staged speech assets in a temporary install."""
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

desktop = Path(__file__).resolve().parents[3]
dist = desktop / "services/voice-input/dist"
compiler = os.environ.get("AAW_MAKENSIS") or Path(os.environ["LOCALAPPDATA"]) / "tauri/NSIS-3.13/makensis.exe"
template = (desktop / "src-tauri/installer/installer.nsi").read_text(encoding="utf8")
block = template.split("  ; Copy main executable", 1)[1].split("  ; Copy external binaries", 1)[0]
extract = template.split("Function AawExtractDesktop\n", 1)[1].split("FunctionEnd", 1)[0]
stop = template.split("!macro AawStopSidecar\n", 1)[1].split("!macroend", 1)[0]
files = sorted(x for x in dist.rglob("*") if x.is_file())
names = {f: str(Path("voice-input") / f.relative_to(dist)) for f in files}
block = re.sub(r"{{#each resources_dirs}}(.*?){{/each}}", lambda m: "".join(
    m[1].replace("{{this}}", name) for name in sorted({str(Path(n).parent) for n in names.values()})
), block, flags=re.S)
block = re.sub(r"{{#each resources}}(.*?){{/each}}", lambda m: "".join(
    m[1].replace("{{this.[1]}}", name).replace("{{no-escape @key}}", str(f).replace("$","$$"))
    for f,name in names.items()
), block, flags=re.S)
with tempfile.TemporaryDirectory() as temp:
    root = Path(temp)
    (root / "desktop.exe").write_bytes(b"isolated host")
    script = root / "installer.nsi"
    script.write_text(r'''Unicode true
RequestExecutionLevel user
Name "AAW TinyASR"
SilentInstall silent
SetCompressor /SOLID "lzma"
SetCompressorDictSize 16
OutFile "${OUTFILE}"
!define MAINBINARYSRCPATH "desktop.exe"
!include LogicLib.nsh
!include Win\RestartManager.nsh
!define /IfNDef ERROR_MORE_DATA 234
Var AawStage
Var UpdateMode
Function AawExtractDesktop
''' + extract + '''FunctionEnd
Function AawReportStage
FunctionEnd
Function .onInit
StrCpy $UpdateMode 1
FunctionEnd
!macro AawStopSidecar
''' + stop + '!macroend\nSection Install\nSetOutPath "$INSTDIR"\n' + block + '\nSectionEnd\n', encoding="utf-8-sig")
    subprocess.run([compiler, "/V1", "/DOUTFILE=full.exe", script], check=True)
    subprocess.run([sys.executable, desktop / "scripts/build-delta.py", script, compiler], cwd=root, check=True)
    dest = root / "中文安装目录"
    for name in ("full", "delta"):
        package = root / (name + ".exe")
        subprocess.run(f'"{package}" /S /UPDATE /D={dest}', check=True, timeout=90)
        voice = dest / "voice-input"
        subprocess.run([sys.executable, "-X", "utf8", desktop / "services/voice-input/tests/trial.py",
                        voice / "aaw-voice.exe"], check=True)
        for source, relative in names.items():
            assert (dest / relative).read_bytes() == source.read_bytes(), relative
        print(name, package.stat().st_size)
