"""编译正式模板的文件安装段，隔离注册表、快捷方式和真实安装目录。"""

import os
import re
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path


@unittest.skipUnless(os.name == "nt", "需要 Windows NSIS")
class InstallerFiles(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.dest = self.root / "Program Files/AAW/AAW Desktop"
        self.sidecar = self.dest / "agent-browser/agent-browser.exe"
        self.sidecar.parent.mkdir(parents=True)
        self.main = self.dest / "desktop.exe"
        self.main.write_bytes(b"old")
        self.compiler = os.environ.get("AAW_MAKENSIS") or (
            Path(os.environ["LOCALAPPDATA"]) / "tauri/NSIS-3.13/makensis.exe"
        )

    def build(self, full=False, missing_model=False, unpack_error=False):
        template = (
            Path(__file__).parents[1] / "src-tauri/installer/installer.nsi"
        ).read_text(encoding="utf8")
        block = template.split("  ; Copy main executable", 1)[1].split(
            "  ; Copy external binaries", 1
        )[0]
        (self.root / "desktop.exe").write_bytes(b"updated")
        (self.root / "resource").write_bytes(b"updated")
        resources = [self.sidecar]
        if full:
            resources.append(self.dest / "workflow-engine/workflow_service.exe")
        block = re.sub(
            r"{{#each resources_dirs}}(.*?){{/each}}",
            lambda m: "".join(
                m[1].replace("{{this}}", file.parent.name) for file in resources
            ),
            block, flags=re.S,
        )
        block = re.sub(
            r"{{#each resources}}(.*?){{/each}}",
            lambda m: "".join(
                m[1].replace("{{this.[1]}}", str(file.relative_to(self.dest))).replace(
                    "{{no-escape @key}}", "resource"
                )
                for file in resources
            ),
            block, flags=re.S,
        )
        definitions = "!define AAW_DELTA"
        if full:
            components = self.root / "components.nsi"
            (self.root / "cached").write_bytes(b"from components")
            source = r'''Unicode true
RequestExecutionLevel user
Name "AAW components"
OutFile "components.exe"
Section
  SetOutPath $INSTDIR
  CreateDirectory "$INSTDIR\senseready"
  File "/oname=senseready\model.int8.onnx" "resource"
  File "/oname=senseready\tokens.txt" "resource"
  File "/oname=onnxruntime.dll" "resource"
  File "/oname=sherpa-onnx-c-api.dll" "resource"
  File "/oname=workflow_service.exe" "cached"
'''
            if unpack_error:
                source += "SetErrorLevel 2\n"
            if missing_model:
                source = source.replace("model.int8.onnx", "wrong.onnx")
            components.write_text(source + "SectionEnd\n", encoding="utf-8-sig")
            subprocess.run([self.compiler, "/V2", components], check=True)
            definitions = '!define AAW_USE_COMPONENTS\n!define AAW_COMPONENT_CACHE "components.exe"'
            (self.dest / "voice-input/senseready").mkdir(parents=True)
        report = template.split("Function AawReportStage\n", 1)[1].split("FunctionEnd", 1)[0]
        script = self.root / "probe.nsi"
        script.write_text(
            r'''Unicode true
RequestExecutionLevel user
Name "AAW files test"
OutFile "probe.exe"
!define MAINBINARYSRCPATH "desktop.exe"
!include LogicLib.nsh
Var AawInner
Var AawProgressPath
Var AawStage
Function AawReportStage
''' + report + "FunctionEnd\n" + definitions + r'''
Section Install
  StrCpy $AawInner 1
  StrCpy $AawProgressPath "$EXEDIR\stage"
  StrCpy $AawStage "files"
  Call AawReportStage
  StrCpy $INSTDIR "$EXEDIR\Program Files\AAW\AAW Desktop"
  SetOutPath $INSTDIR
''' + block + "\nSectionEnd\n",
            encoding="utf-8-sig",
        )
        subprocess.run([self.compiler, "/V2", script], check=True)

    def install(self):
        return subprocess.run(
            [self.root / "probe.exe", "/S", "/AAW-INNER", "/UPDATE"], timeout=15
        ).returncode

    def test_full_installer_identifies_blocked_file_before_replacing_desktop(self):
        self.build(full=True)
        self.sidecar.write_bytes(b"old")
        import _winapi

        # 只允许其他进程读，要求安装器能报告 Windows 共享冲突 (32)。
        handle = _winapi.CreateFile(str(self.sidecar), 0x80000000, 1, 0, 3, 0, 0)
        try:
            self.assertNotEqual(self.install(), 0)
            self.assertEqual(
                (self.root / "stage").read_text(),
                r"file-error:check:32:agent-browser\agent-browser.exe",
            )
            self.assertEqual(self.main.read_bytes(), b"old")
        finally:
            _winapi.CloseHandle(handle)
        self.assertEqual(self.install(), 0)
        self.assertEqual(self.sidecar.read_bytes(), b"updated")
        self.assertEqual(
            (self.dest / "workflow-engine/workflow_service.exe").read_bytes(),
            b"from components",
        )

    def test_cannot_report_success_if_the_main_executable_was_not_written(self):
        self.build()
        self.main.unlink()
        subprocess.run(
            ["icacls", self.dest, "/deny", "*S-1-1-0:(WD)"],
            check=True, stdout=subprocess.DEVNULL,
        )
        self.assertNotEqual(self.install(), 0)

    def test_delta_fails_if_a_resource_directory_cannot_be_created(self):
        self.build()
        self.sidecar.parent.rmdir()
        self.sidecar.parent.write_bytes(b"not a directory")
        self.assertNotEqual(self.install(), 0)

    def test_cannot_report_success_when_windows_denies_a_new_resource(self):
        self.build()
        # 只禁止在临时子目录中新建文件，预检时还没有目标文件。
        subprocess.run(
            ["icacls", self.sidecar.parent, "/deny", "*S-1-1-0:(WD)"],
            check=True, stdout=subprocess.DEVNULL,
        )
        self.assertNotEqual(self.install(), 0)

    def test_component_failure_reports_unpack_error_and_discards_staging(self):
        self.build(full=True, unpack_error=True)
        self.assertNotEqual(self.install(), 0)
        self.assertEqual((self.root / "stage").read_text(), "file-error:unpack:2:components.exe")
        self.assertFalse(list(self.dest.glob("*.tmp")))

    def test_incomplete_component_reports_the_missing_asset_and_keeps_the_old_model(self):
        self.build(full=True, missing_model=True)
        model = self.dest / "voice-input/senseready/model.int8.onnx"
        model.write_bytes(b"old")
        self.assertNotEqual(self.install(), 0)
        self.assertEqual(
            (self.root / "stage").read_text(),
            r"file-error:unpack:-:voice-input\senseready\model.int8.onnx",
        )
        self.assertEqual(model.read_bytes(), b"old")
        self.assertFalse(list(self.dest.glob("*.tmp")))

    def test_full_write_failure_identifies_resource_and_discards_uncommitted_files(self):
        self.build(full=True)
        subprocess.run(
            ["icacls", self.sidecar.parent, "/deny", "*S-1-1-0:(WD)"],
            check=True, stdout=subprocess.DEVNULL,
        )
        self.assertNotEqual(self.install(), 0)
        self.assertEqual(
            (self.root / "stage").read_text(),
            r"file-error:write:-:agent-browser\agent-browser.exe",
        )
        self.assertFalse(list(self.dest.glob("*.tmp")))

    def test_running_sidecar_preserves_old_installation_until_retry(self):
        self.build()
        shutil.copyfile(Path(os.environ["SystemRoot"]) / "System32/ping.exe", self.sidecar)
        with subprocess.Popen(
            [self.sidecar, "-t", "127.0.0.1"],
            creationflags=subprocess.CREATE_NO_WINDOW,
            stdout=subprocess.DEVNULL,
        ) as running:
            try:
                self.assertNotEqual(self.install(), 0)
                self.assertEqual(self.main.read_bytes(), b"old")
                self.assertIsNone(running.poll())
            finally:
                running.terminate()
        self.assertEqual(self.install(), 0)
        self.assertEqual(self.sidecar.read_bytes(), b"updated")
        self.assertEqual(self.main.read_bytes(), b"updated")


if __name__ == "__main__":
    unittest.main()
