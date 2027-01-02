"""以临时发布密钥验证完整安装包与增量包的公开签名契约。"""

import base64
import hashlib
import json
import os
import re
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
        dest = self.root / "中文 app"
        dest.mkdir()
        (dest / "desktop.exe").write_bytes(b"old")
        lines = [
            "Unicode true",
            'SetCompressor /SOLID "lzma"',
            "SetCompressorDictSize 16",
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
        guard = template.split("  ; Copy resources")[0].rsplit("  !ifndef AAW_DELTA", 1)[1]
        lines.append("  !ifndef AAW_DELTA" + guard)
        for name in [
            "tinyasr/zh.tzf",
            "tinyasr/silero_vad.onnx",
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
                f'"{self.root / "delta.exe"}" /UPDATE /D={dest}',
                timeout=20,
                check=False,
            ).returncode

        delta = (self.root / "delta.nsi").read_text(encoding="utf-8-sig")
        self.assertIn("verify-resources.exe", delta)
        self.assertNotIn("powershell.exe", delta.lower())
        for asset in (dest / "voice-input").rglob("*"):
            if asset.is_file():
                with self.subTest(asset=asset.name):
                    asset.write_bytes(b"xxxx")
                    self.assertEqual(install(), 2)
                    self.assertEqual((dest / "desktop.exe").read_bytes(), b"old")
                    asset.write_bytes(b"data")
        f.unlink()
        self.assertEqual(install(), 2)
        f.write_bytes(b"data")
        linked = dest / "voice-input/tinyasr"
        original = self.root / "real"
        linked.rename(original)
        subprocess.run(["cmd", "/c", "mklink", "/J", linked, original], check=True)
        try:
            self.assertEqual(install(), 2)
            self.assertEqual((dest / "desktop.exe").read_bytes(), b"old")
        finally:
            linked.rmdir()
            original.rename(linked)
        self.assertEqual(install(), 0)
        self.assertEqual(
            (dest / "desktop.exe").read_bytes(), (self.root / "notes.md").read_bytes()
        )
        saved = self.root / "original.dll"
        saved.hardlink_to(f)
        replacement = self.root / "new.dll"
        replacement.write_bytes(b"new")
        # 直接渲染正式模板的主程序和资源写入段，避免测试遗漏真实写入顺序。
        block = template.split("  ; Copy main executable", 1)[1].split(
            "  ; Copy external binaries", 1
        )[0]
        dirs = block.split("{{#each resources_dirs}}")[1].split("{{/each}}")[0]
        block = block.replace(
            "{{#each resources_dirs}}" + dirs + "{{/each}}",
            dirs.replace("{{this}}", r"voice-input\tinyasr"),
        )
        targets = sorted(x for x in (dest / "voice-input").rglob("*") if x.is_file())
        files = [dest / "extra.txt", *targets]
        block = re.sub(
            r"{{#each resources}}(.*?){{/each}}",
            lambda m: "".join(
                m[1].replace("{{this.[1]}}", str(x.relative_to(dest))).replace(
                    "{{no-escape @key}}", str(replacement)
                )
                for x in files
            ),
            block, flags=re.S,
        )
        main = self.root / "desktop.exe"
        main.write_bytes(b"updated")
        stop_sidecar = template.split("!macro AawStopSidecar\n", 1)[1].split(
            "!macroend", 1
        )[0]
        prelude = (
            "!include Win\\RestartManager.nsh\n!define /IfNDef ERROR_MORE_DATA 234\n"
            f"!macro AawStopSidecar\n{stop_sidecar}!macroend"
        )
        extract = template.split("Function AawExtractDesktop\n", 1)[1].split("FunctionEnd", 1)[0]
        full_script = "\n".join(
            lines[: lines.index("  !ifndef AAW_DELTA" + guard)]
            + [f'!define MAINBINARYSRCPATH "{main}"', block, "SectionEnd",
               "Function AawExtractDesktop", extract, "FunctionEnd"]
        ).replace(
            "Var UpdateMode",
            "Var UpdateMode\nVar AawStage\nFunction AawReportStage\nFunctionEnd\n" + prelude,
        )
        nsi.write_text(
            full_script.replace("\x24{OUTFILE}", "full.exe"), encoding="utf-8-sig"
        )
        subprocess.run([compiler, "/V1", nsi], check=True)
        model = dest / "voice-input/tinyasr/zh.tzf"
        model.write_bytes(b"unchanged")

        def inventory():
            return {
                x.relative_to(dest): hashlib.sha256(x.read_bytes()).digest()
                for x in dest.rglob("*")
                if x.is_file()
            }

        before = inventory()
        for target in targets:
            with self.subTest(locked=target.name), target.open("rb"):
                failed = subprocess.run(
                    f'"{self.root / "full.exe"}" /D={dest}', timeout=20, check=False
                )
                self.assertNotEqual(failed.returncode, 0)
                self.assertEqual(inventory(), before)
        subprocess.run(f'"{self.root / "full.exe"}" /D={dest}', timeout=20, check=True)
        self.assertEqual((dest / "desktop.exe").read_bytes(), b"updated")
        self.assertEqual(saved.read_bytes(), b"data")
        self.assertEqual(f.read_bytes(), b"new")
        fresh = self.root / "fresh"
        fresh.mkdir()
        subprocess.run([self.root / "full.exe", f"/D={fresh}"], timeout=20, check=True)
        self.assertEqual((fresh / "desktop.exe").read_bytes(), b"updated")
        for target in targets:
            self.assertEqual((fresh / target.relative_to(dest)).read_bytes(), b"new")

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
            Path(__file__).parents[1] / "services/voice-input" / "dictionary.json",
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
            "tinyasr/zh.tzf",
            "tinyasr/silero_vad.onnx",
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
        self.assertEqual(len(delta["resources"]), 2)


if __name__ == "__main__":
    unittest.main()
