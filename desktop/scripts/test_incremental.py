"""以临时发布密钥验证完整安装包与增量包的公开签名契约。"""

import base64
import hashlib
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


class Release(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.key = Ed25519PrivateKey.generate()
        self.full = self.root / "AAW-Desktop-1.2.3-windows-x64-setup.exe"
        self.full.write_bytes(b"full")
        (self.root / "notes.md").write_text(
            "# AAW Desktop 1.2.3\n发布日期：2026-01-01\n\n测试", encoding="utf8"
        )

    def sign(self):
        return subprocess.run(
            [
                sys.executable,
                str(Path(__file__).with_name("sign-update.py")),
                "--directory",
                self.root,
                "--version",
                "1.2.3",
                "--notes-file",
                self.root / "notes.md",
            ],
            check=False,
            env=dict(
                os.environ,
                AAW_DESKTOP_SIGNING_KEY=base64.b64encode(
                    self.key.private_bytes_raw()
                ).decode(),
                AAW_DESKTOP_UPDATE_PUBLIC_KEY=base64.b64encode(
                    self.key.public_key().public_bytes_raw()
                ).decode(),
            ),
        )

    def read(self, name):
        env = json.loads((self.root / name).read_bytes())
        data = base64.b64decode(env["payload"])
        self.key.public_key().verify(base64.b64decode(env["signature"]), data)
        return json.loads(data)

    @unittest.skipUnless(os.name == "nt", "需要 NSIS")
    def test_installer(self):
        compiler = Path(
            os.environ.get("AAW_MAKENSIS")
            or Path(os.environ["LOCALAPPDATA"]) / "tauri/NSIS-3.13/makensis.exe"
        )
        dest = self.root / "app"
        dest.mkdir()
        (dest / "desktop.exe").write_bytes(b"old")
        lines = [
            "Unicode true",
            'SetCompressor /SOLID "lzma"',
            "SetCompressorDictSize 64",
            'Name "Test"',
            "RequestExecutionLevel user",
            "SilentInstall silent",
            'OutFile "\x24{OUTFILE}"',
            "Var UpdateMode",
            "Function .onInit",
            "StrCpy \x24UpdateMode 1",
            "FunctionEnd",
            "Section Install",
            'SetOutPath "\x24INSTDIR"',
        ]
        template = (
            Path(__file__).parents[1] / "src-tauri/installer/installer.nsi"
        ).read_text(encoding="utf8")
        guard = template.split("  !ifndef AAW_DELTA")[1].split("  ; Copy resources")[0]
        lines.append("  !ifndef AAW_DELTA" + guard)
        for name in [
            "senseready/model.int8.onnx",
            "senseready/tokens.txt",
            "onnxruntime.dll",
            "sherpa-onnx-c-api.dll",
        ]:
            f = dest / "voice-input" / name
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(b"data")
            lines.append(f'File /a "/oname={f.relative_to(dest)}" "{f}"')
        lines += ['File "/oname=desktop.exe" "notes.md"', "SectionEnd"]
        nsi = self.root / "installer.nsi"
        nsi.write_text("\n".join(lines), encoding="utf-8-sig")
        subprocess.run(
            [sys.executable, Path(__file__).with_name("build-delta.py"), nsi, compiler],
            check=True,
        )

        def install():
            return subprocess.run(
                [self.root / "delta.exe", "/UPDATE", f"/D={dest}"],
                timeout=20,
                check=False,
            ).returncode

        f.write_bytes(b"xxxx")
        self.assertNotEqual(install(), 0)
        self.assertEqual((dest / "desktop.exe").read_bytes(), b"old")
        f.write_bytes(b"data")
        self.assertEqual(install(), 0)
        self.assertEqual(
            (dest / "desktop.exe").read_bytes(), (self.root / "notes.md").read_bytes()
        )
        saved = self.root / "original.dll"
        saved.hardlink_to(f)
        replacement = self.root / "new.dll"
        replacement.write_bytes(b"new")
        full_lines = lines[: lines.index("  !ifndef AAW_DELTA" + guard) + 1]
        full_lines += [
            'CreateDirectory "$INSTDIR\\voice-input\\senseready"',
            'SetOutPath "$R8"',
        ]
        full_lines += [
            line.replace(str(f) + '"', str(replacement) + '"')
            if line.endswith(str(f) + '"')
            else line
            for line in lines
            if line.startswith("File /a")
        ]
        full_script = "\n".join(
            full_lines
            + ['SetOutPath "$INSTDIR"', "!insertmacro AawCommit", "SectionEnd"]
        )
        nsi.write_text(
            full_script.replace("\x24{OUTFILE}", "full.exe"), encoding="utf-8-sig"
        )
        subprocess.run([compiler, "/V1", nsi], check=True)
        model = dest / "voice-input/senseready/model.int8.onnx"
        model.write_bytes(b"unchanged")
        with f.open("rb"):
            failed = subprocess.run(
                [self.root / "full.exe", f"/D={dest}"], timeout=20, check=False
            )
        self.assertNotEqual(failed.returncode, 0)
        self.assertEqual(model.read_bytes(), b"unchanged")
        subprocess.run([self.root / "full.exe", f"/D={dest}"], timeout=20, check=True)
        self.assertEqual(saved.read_bytes(), b"data")
        self.assertEqual(f.read_bytes(), b"new")

    def test_resource(self):
        terms = self.root / "dictionary.json"
        terms.write_text('[{"from":"test","to":"Rust"}]')
        args = [
            sys.executable,
            Path(__file__).with_name("sign-resource.py"),
            self.root,
            "dictionary",
            "1.1.0",
        ]
        env = dict(
            os.environ,
            AAW_DESKTOP_SIGNING_KEY=base64.b64encode(
                self.key.private_bytes_raw()
            ).decode(),
            AAW_DESKTOP_UPDATE_PUBLIC_KEY=base64.b64encode(
                self.key.public_key().public_bytes_raw()
            ).decode(),
        )
        subprocess.run(args, env=env, check=True)
        data = (self.root / "dictionary.aawresource").read_bytes()
        length = int.from_bytes(data[5:9], "little")
        (entry,) = json.loads(data[9 : 9 + length])
        self.key.public_key().verify(
            base64.b64decode(entry["signature"]), base64.b64decode(entry["payload"])
        )
        self.assertEqual(data[9 + length :], terms.read_bytes())
        terms.write_text('[{"from":"test","to":"Rust","regex":".*"}]')
        self.assertNotEqual(
            subprocess.run(args, env=env, capture_output=True, check=False).returncode,
            0,
        )

    def test_first_party_dictionary(self):
        import shutil

        shutil.copyfile(
            Path(__file__).parents[1] / "voice-input" / "dictionary.json",
            self.root / "dictionary.json",
        )
        env = dict(
            os.environ,
            AAW_DESKTOP_SIGNING_KEY=base64.b64encode(
                self.key.private_bytes_raw()
            ).decode(),
            AAW_DESKTOP_UPDATE_PUBLIC_KEY=base64.b64encode(
                self.key.public_key().public_bytes_raw()
            ).decode(),
        )
        subprocess.run(
            [
                sys.executable,
                Path(__file__).with_name("sign-resource.py"),
                self.root,
                "dictionary",
                "1.0.1",
            ],
            env=env,
            check=True,
        )
        terms = json.loads((self.root / "dictionary.json").read_bytes())
        self.assertTrue(
            {"CodeHub", "DTS", "CLI", "MR"} <= {entry["to"] for entry in terms}
        )

    def test_pair(self):
        (self.root / "AAW-Desktop-1.2.3-windows-x64-delta.exe").write_bytes(b"dlt")
        resources = self.root / "voice-input"
        for name in [
            "senseready/model.int8.onnx",
            "senseready/tokens.txt",
            "onnxruntime.dll",
            "sherpa-onnx-c-api.dll",
        ]:
            f = resources / name
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(b"data")
        (self.root / "install-size.json").write_text("123456")
        catalog = self.root / "delta-resources.json"
        catalog.write_text(
            json.dumps(
                [
                    {
                        "file_name": f.name,
                        "size": 4,
                        "sha256": hashlib.sha256(b"data").hexdigest(),
                    }
                    for f in resources.rglob("*")
                    if f.is_file()
                ]
            )
        )
        resources.rename(self.root / "not-uploaded")
        self.assertEqual(self.sign().returncode, 0)
        full = self.read("desktop-update.json")
        self.assertEqual(
            (full["schema"], full["kind"], full["file_name"]),
            (1, "nsis", self.full.name),
        )
        self.assertEqual(full["installed_size"], 123456)
        delta = self.read("desktop-delta.json")
        self.assertEqual(delta["full_sha256"], hashlib.sha256(b"full").hexdigest())
        self.assertEqual(delta["sha256"], hashlib.sha256(b"dlt").hexdigest())
        self.assertEqual(len(delta["resources"]), 4)


if __name__ == "__main__":
    unittest.main()
