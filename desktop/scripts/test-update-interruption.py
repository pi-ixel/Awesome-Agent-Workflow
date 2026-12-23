"""在临时安装目录模拟交接进程与安装器同时退出，不修改系统安装。"""

import hashlib
import os
import subprocess
import tempfile
import time
from pathlib import Path

import psutil

helper = Path(__file__).resolve().parents[1] / "src-tauri/src/update_handoff.ps1"
compiler = Path(os.environ["LOCALAPPDATA"]) / "tauri/NSIS-3.13/makensis.exe"
with tempfile.TemporaryDirectory() as tmp:
    root = Path(tmp)
    app = root / "app"
    app.mkdir()
    exe = app / "desktop.exe"
    (root / "old.nsi").write_text(
        r"""
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "app\desktop.exe"
Section
FileOpen $0 "$EXEDIR\restarted" w
FileWrite $0 "old"
FileClose $0
SectionEnd
""",
        encoding="ascii",
    )
    subprocess.run([compiler, "/V2", "old.nsi"], cwd=root, check=True)
    original = exe.read_bytes()
    (app / "user.txt").write_bytes(b"user")
    setup = root / "interrupt.exe"
    (root / "interrupt.nsi").write_text(
        r"""
Unicode true
RequestExecutionLevel user
SilentInstall silent
OutFile "interrupt.exe"
Section
StrCmp $INSTDIR "$EXEDIR\app" +2
Abort
FileOpen $0 "$INSTDIR\desktop.exe" w
FileWrite $0 "new"
FileClose $0
Sleep 60000
SectionEnd
""",
        encoding="ascii",
    )
    subprocess.run([compiler, "/V2", "interrupt.nsi"], cwd=root, check=True)
    process = psutil.Popen(
        [
            "pwsh",
            "-NoProfile",
            "-File",
            helper,
            "-ParentPid",
            "2147483647",
            "-Installer",
            setup,
            "-Destination",
            app,
            "-Executable",
            exe,
            "-Ready",
            root / "ready",
            "-Log",
            root / "log",
            "-ExpectedSha256",
            hashlib.sha256(setup.read_bytes()).hexdigest(),
            "-TargetVersion",
            "1.0.1",
            "-Delta",
        ],
        creationflags=subprocess.CREATE_NO_WINDOW,
    )
    try:
        for _ in range(200):
            if exe.read_bytes() == b"new":
                break
            time.sleep(0.05)
        else:
            raise RuntimeError((root / "log").read_text(encoding="utf-8-sig"))
        (live,) = root.glob("*.pending")
        busy = subprocess.run(
            [
                "pwsh",
                "-NoProfile",
                "-File",
                helper,
                "-RecoverId",
                live.stem,
                "-Destination",
                app,
                "-Ready",
                root / "busy.ready",
                "-Log",
                root / "log",
            ],
            check=False,
            capture_output=True,
            timeout=10,
        )
        assert busy.returncode != 0 and not (root / "busy.ready").exists()
    finally:
        children = [p for p in process.children() if Path(p.exe()) == setup]
        process.kill()
        process.wait(5)
        for child in children:
            child.kill()
            child.wait(5)
    (pending,) = root.glob("*.pending")
    backup = pending.with_suffix("")
    assert (backup / "desktop.exe").read_bytes() == original
    assert exe.read_bytes() == b"new"
    print(
        "Interrupted: pending and backup intact, incomplete application still installed"
    )

    def recover():
        return subprocess.run(
            [
                "powershell.exe",
                "-NonInteractive",
                "-NoProfile",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                helper,
                "-RecoverId",
                backup.name,
                "-Destination",
                app,
                "-Ready",
                root / "recover.ready",
                "-Log",
                root / "log",
            ],
            check=False,
            capture_output=True,
            text=True,
            encoding="utf8",
            errors="replace",
        )

    record = pending.read_bytes()
    pending.write_bytes(b"invalid")
    assert recover().returncode != 0 and exe.read_bytes() == b"new"
    pending.write_bytes(record)
    (backup / "desktop.exe").write_bytes(b"bad")
    assert recover().returncode != 0 and pending.exists() and exe.read_bytes() == b"new"
    (backup / "desktop.exe").write_bytes(original)
    backup.with_suffix(".launched").write_text("100")
    backup.with_suffix(".ok").write_text("1.0.1/99")
    if binary := os.getenv("AAW_010_TEST_BINARY"):
        subprocess.run(
            [binary, "recover_fixture_on_startup", "--ignored", "--nocapture"],
            check=True,
            cwd=root,
            timeout=90,
        )
        for _ in range(200):
            if (app / "restarted").is_file() and not backup.exists():
                break
            time.sleep(0.05)
        assert (app / "restarted").read_bytes() == b"old"
        print(
            "Rust startup handed ownership to Windows PowerShell and relaunched old executable"
        )
    else:
        result = recover()
        assert result.returncode == 0, result.stderr
    assert not pending.exists()
    assert exe.read_bytes() == original
    assert (app / "user.txt").read_bytes() == b"user"
    assert (root / "failed-version").read_text() == "1.0.1"
    print("Orphan recovery restored the application and preserved user data")

    # Repeat the crash window after a successful handshake, before marker deletion.
    backup.mkdir(exist_ok=True)
    (backup / "desktop.exe").write_bytes(original)
    exe.write_bytes(b"new")
    pending.write_bytes(record)
    backup.with_suffix(".launched").write_text("100")
    backup.with_suffix(".ok").write_text("1.0.1/100")
    result = recover()
    assert result.returncode == 0, result.stderr
    assert exe.read_bytes() == b"new" and not pending.exists()
    print("Confirmed version preserved; live lease and corrupt backup rejected")
