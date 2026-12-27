"""在临时目录中回放两个已解包的 Windows 版本，不写注册表或桌面快捷方式。"""

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import psutil


def digest(path):
    with path.open("rb") as data:
        return hashlib.file_digest(data, "sha256").hexdigest()


def files(root):
    for path in root.rglob("*"):
        if path.is_file() and "$PLUGINSDIR" not in path.parts:
            yield path.relative_to(root), path


def install(package, dest):
    begin = time.perf_counter()
    process = psutil.Popen([package, "/S", "/UPDATE", f"/D={dest}"])
    cpu = read = write = peak = 0
    while process.poll() is None:
        try:
            cpu = sum(process.cpu_times()[:2])
            io = process.io_counters()
            read, write = io.read_bytes, io.write_bytes
            peak = max(peak, process.memory_info().peak_wset)
        except psutil.NoSuchProcess:
            pass
        time.sleep(0.01)
    assert process.returncode == 0
    return {
        "seconds": round(time.perf_counter() - begin, 3),
        "cpu": cpu,
        "read": read,
        "write": write,
        "peak": peak,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("old", type=Path)
    parser.add_argument("new", type=Path)
    args = parser.parse_args()
    compiler = Path(os.environ["LOCALAPPDATA"]) / "tauri/NSIS-3.13/makensis.exe"
    with tempfile.TemporaryDirectory(prefix="aaw010-") as temp:
        root = Path(temp)
        script = root / "installer.nsi"
        template = (
            Path(__file__).parents[1] / "src-tauri/installer/installer.nsi"
        ).read_text(encoding="utf8")
        guard = template.split("  ; Copy resources")[0].rsplit("  !ifndef AAW_DELTA", 1)[1]
        lines = [
            "Unicode true",
            "RequestExecutionLevel user",
            "SilentInstall silent",
            'SetCompressor /SOLID "lzma"',
            "SetCompressorDictSize 16",
            '!define OUTFILE "full.exe"',
            'OutFile "${OUTFILE}"',
            "Var UpdateMode",
            "Var AawStage",
            "Function AawReportStage",
            "FunctionEnd",
            "Function .onInit",
            "StrCpy $UpdateMode 1",
            "FunctionEnd",
            "Section Install",
            r'StrCmp $INSTDIR "$EXEDIR\stage" +2',
            "Abort",
            "SetOutPath $INSTDIR",
            "  !ifndef AAW_DELTA" + guard,
        ]
        expected = {}
        for name, src in sorted(files(args.new.resolve())):
            assert not set(str(src)) & set('"$\n\r')
            expected[name] = digest(src)
            if name.parent != Path("."):
                lines.append(f'CreateDirectory "$INSTDIR\\{name.parent}"')
            lines.extend(
                ["!ifndef AAW_DELTA", f'!insertmacro AawStage "{name}"', "!endif"]
            )
            lines.append(f'File /a "/oname={name}" "{src}"')
            lines.append('SetOutPath "$INSTDIR"')
        lines.extend(
            ["!ifndef AAW_DELTA", "!insertmacro AawCommit", "!endif", "SectionEnd"]
        )
        script.write_text("\n".join(lines), encoding="utf-8-sig")
        full = subprocess.Popen([compiler, "/V1", script])
        subprocess.run(
            [
                sys.executable,
                Path(__file__).with_name("build-delta.py"),
                script,
                compiler,
            ],
            check=True,
        )
        assert full.wait() == 0
        for mode in ["delta", "full", "full", "delta"]:
            dest = root / "stage"
            assert not dest.exists()
            for name, src in files(args.old.resolve()):
                target = dest / name
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(src, target)
            package = root / (mode + ".exe")
            before = (dest / "voice-input/senseready/model.int8.onnx").stat().st_ino
            result = install(package, dest)
            assert all(digest(dest / name) == value for name, value in expected.items())
            if mode == "delta":
                assert (
                    before
                    == (dest / "voice-input/senseready/model.int8.onnx").stat().st_ino
                )
            print(
                json.dumps(
                    dict(
                        mode=mode,
                        files=len(expected),
                        size=package.stat().st_size,
                        **result,
                    )
                ),
                flush=True,
            )
            assert dest.resolve() == root.resolve() / "stage"
            shutil.rmtree(dest)
