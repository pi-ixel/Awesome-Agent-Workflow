"""在另一卷的系统临时目录创建一次性签名包，运行真实语音资源回归。"""

import argparse
import base64
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


def encode(value):
    return base64.b64encode(value).decode("ascii")


parser = argparse.ArgumentParser()
parser.add_argument("app", type=Path, help="解包后的 voice-input 目录")
parser.add_argument(
    "exe", type=Path, help="支持 --probe 的 aaw-voice.exe"
)
args = parser.parse_args()
desktop = Path(__file__).resolve().parents[1]
app = args.app.resolve(strict=True)
exe = args.exe.resolve(strict=True)
with tempfile.TemporaryDirectory(prefix="d010-") as name:
    root = Path(name)
    if root.drive.lower() == app.drive.lower():
        parser.error("请把 TEMP 和 TMP 设置到另一卷")
    shutil.copytree(app / "tinyasr", root / "tinyasr")
    shutil.copyfile(desktop / "services/voice-input/dictionary.json", root / "dictionary.json")
    key = Ed25519PrivateKey.generate()
    public = encode(key.public_key().public_bytes_raw())
    (root / "pub").write_text(public, encoding="ascii")
    for kind, minor in [
        ("model", 1),
        ("dictionary", 1),
        ("dictionary", 2),
        ("model", 2),
    ]:
        if kind == "model" and minor == 2:
            # 添加合法 ONNX 文档字段，使第二版摘要不同且不改变 VAD 图的行为。
            vad = root / "tinyasr/silero_vad.onnx"
            with vad.open("ab") as out:
                out.write(b"\x32\x03v12")
        subprocess.run(
            [sys.executable, "scripts/sign-resource.py", root, kind, f"1.{minor}.0"],
            cwd=desktop,
            check=True,
            env=dict(
                os.environ,
                AAW_DESKTOP_SIGNING_KEY=encode(key.private_bytes_raw()),
                AAW_DESKTOP_UPDATE_PUBLIC_KEY=public,
            ),
        )
        (root / f"{kind}.aawresource").rename(root / f"{kind}{minor}")
    subprocess.run(
        [
            "cargo",
            "test",
            "--manifest-path",
            "src-tauri/Cargo.toml",
            "--locked",
            "--features",
            "full-offline",
            "--lib",
            "real_resource_roundtrip",
            "--",
            "--ignored",
            "--nocapture",
        ],
        cwd=desktop,
        check=True,
        env=dict(
            os.environ, AAW_010_APP=str(app), AAW_010_EXE=str(exe), AAW_010_FIXTURE=name
        ),
    )
