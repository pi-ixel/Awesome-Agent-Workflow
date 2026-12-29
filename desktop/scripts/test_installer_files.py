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

    def template(self):
        return (
            Path(__file__).parents[1] / "src-tauri/installer/installer.nsi"
        ).read_text(encoding="utf8")

    def test_full_compression_is_independent_of_component_cache(self):
        self.assertRegex(
            self.template(),
            r'!ifndef AAW_DELTA\s+SetCompressor zlib\s+!else\s+SetCompressor /SOLID "{{compression}}"',
        )

    def stop_sidecar_macro(self, template):
        body = template.split("!macro AawStopSidecar\n", 1)[1].split("!macroend", 1)[0]
        return (
            "!include Win\\RestartManager.nsh\n!define /IfNDef ERROR_MORE_DATA 234\n"
            "!macro AawStopSidecar\n" + body + "!macroend\n"
        )

    def program(self, path):
        """用 ping 冒充 agent-browser 的后台进程：没有窗口，也不会自己退出。"""
        path.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(Path(os.environ["SystemRoot"]) / "System32/ping.exe", path)

    def spawn(self, exe):
        process = subprocess.Popen(
            [exe, "-t", "127.0.0.1"],
            creationflags=subprocess.CREATE_NO_WINDOW,
            stdout=subprocess.DEVNULL,
        )
        # 清理按相反顺序执行：先结束，再等它放开临时目录里的文件。
        self.addCleanup(process.wait)
        self.addCleanup(process.kill)
        return process

    def build(self, full=False, missing_model=False, unpack_error=False):
        template = self.template()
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
  CreateDirectory "$INSTDIR\tinyasr"
  File "/oname=tinyasr\zh.tzf" "resource"
  File "/oname=tinyasr\silero_vad.onnx" "resource"
  File "/oname=workflow_service.exe" "cached"
'''
            if unpack_error:
                source += "SetErrorLevel 2\n"
            if missing_model:
                source = source.replace("zh.tzf", "wrong.onnx")
            components.write_text(source + "SectionEnd\n", encoding="utf-8-sig")
            subprocess.run([self.compiler, "/V2", components], check=True)
            definitions = '!define AAW_USE_COMPONENTS\n!define AAW_COMPONENT_CACHE "components.exe"'
            (self.dest / "voice-input/tinyasr").mkdir(parents=True)
        extract = template.split("Function AawExtractDesktop\n", 1)[1].split("FunctionEnd", 1)[0]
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
Function AawExtractDesktop
''' + extract + '''FunctionEnd
Function AawReportStage
''' + report + "FunctionEnd\n" + self.stop_sidecar_macro(template) + definitions + r'''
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

    def test_full_upgrade_retires_only_legacy_speech_files(self):
        self.build(full=True)
        voice = self.dest / "voice-input"
        legacy = voice / "senseready"
        legacy.mkdir()
        keep = legacy / "user.txt"
        keep.write_bytes(b"keep")
        old = [legacy / "model.int8.onnx", legacy / "tokens.txt",
               voice / "sherpa-onnx-c-api.dll", voice / "onnxruntime.dll"]
        for file in old:
            file.write_bytes(b"legacy")
        self.assertEqual(self.install(), 0)
        self.assertEqual(keep.read_bytes(), b"keep")
        self.assertFalse(any(path.exists() for path in old))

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
        model = self.dest / "voice-input/tinyasr/zh.tzf"
        model.write_bytes(b"old")
        self.assertNotEqual(self.install(), 0)
        self.assertEqual(
            (self.root / "stage").read_text(),
            r"file-error:unpack:-:voice-input\tinyasr\zh.tzf",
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

    def test_leftover_browser_processes_are_stopped_and_the_update_completes(self):
        self.build()
        self.program(self.sidecar)
        other = self.root / "elsewhere/agent-browser.exe"
        self.program(other)
        # 0.1.132 及更早版本：每个用过浏览器的会话各留一个。
        leftovers = [self.spawn(self.sidecar) for _ in range(3)]
        unrelated = self.spawn(other)
        self.assertEqual(self.install(), 0)
        for process in leftovers:
            self.assertIsNotNone(process.poll())
        # 同名但不是从安装目录启动的进程不受影响。
        self.assertIsNone(unrelated.poll())
        self.assertEqual(self.sidecar.read_bytes(), b"updated")
        self.assertEqual(self.main.read_bytes(), b"updated")

    def test_reused_pid_with_wrong_restart_manager_creation_time_is_not_stopped(self):
        # Keep RM's real PID and the correct executable, but invalidate its FILETIME.
        original = self.template()
        read_pid = "System::Call '*$4(i .r5)'"
        self.assertEqual(original.count(read_pid), 1)
        self.template = lambda: original.replace(
            read_pid, read_pid + "\nSystem::Call '*$4(i r5, i 0, i 0)'"
        )
        self.build()
        self.program(self.sidecar)
        process = self.spawn(self.sidecar)
        self.assertNotEqual(self.install(), 0)
        self.assertIsNone(process.poll())
        self.assertEqual(self.main.read_bytes(), b"old")

    def test_same_name_reader_of_installed_resource_is_not_the_installed_process(self):
        self.build()
        self.program(self.sidecar)
        other = self.root / "other installation/agent-browser.exe"
        other.parent.mkdir()
        # A real process in RM's resource list, not just an unrelated namesake.
        source = self.root / "Reader.cs"
        source.write_text("""
using System;
using System.IO;
class Reader {
    static void Main(string[] args) {
        using (var held = File.Open(args[0], FileMode.Open, FileAccess.Read, FileShare.Read)) {
            Console.WriteLine("ready");
            Console.ReadLine();
        }
    }
}
""", encoding="ascii")
        compiler = Path(os.environ["SystemRoot"]) / "Microsoft.NET/Framework/v4.0.30319/csc.exe"
        subprocess.run([compiler, "/nologo", "/out:" + str(other), source], check=True, timeout=30)
        with subprocess.Popen(
            [other, self.sidecar], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            creationflags=subprocess.CREATE_NO_WINDOW, text=True,
        ) as reader:
            try:
                self.assertEqual(reader.stdout.readline().strip(), "ready")
                result = self.install()
                self.assertIsNone(reader.poll(), "installer stopped a different executable")
                self.assertNotEqual(result, 0)
                self.assertEqual(self.main.read_bytes(), b"old")
                self.assertEqual(
                    (self.root / "stage").read_text(),
                    r"file-error:check:32:agent-browser\agent-browser.exe",
                )
            finally:
                reader.communicate(timeout=10)
        self.assertEqual(self.install(), 0)

    def test_uninstall_stops_leftover_browser_processes(self):
        template = self.template()
        uninstall = template.split("Section Uninstall\n", 1)[1]
        call = uninstall.split('"${PRODUCTNAME}"\n', 1)[1].split(
            "  ; Leave the menu registered", 1
        )[0]
        script = self.root / "uninstall.nsi"
        script.write_text(
            r'''Unicode true
RequestExecutionLevel user
Name "AAW uninstall test"
OutFile "writer.exe"
!include LogicLib.nsh
''' + self.stop_sidecar_macro(template) + r'''
Section Install
  WriteUninstaller "$EXEDIR\uninstall-probe.exe"
SectionEnd
Section Uninstall
''' + call + r'''
  Delete "$INSTDIR\agent-browser\agent-browser.exe"
SectionEnd
''',
            encoding="utf-8-sig",
        )
        subprocess.run([self.compiler, "/V2", script], check=True)
        subprocess.run([self.root / "writer.exe", "/S"], check=True, timeout=15)
        self.program(self.sidecar)
        leftover = self.spawn(self.sidecar)
        # `_?=` 让卸载程序原地同步执行；它必须放在最后，且不能加引号。
        uninstaller = self.root / "uninstall-probe.exe"
        subprocess.run(f'"{uninstaller}" /S _?={self.dest}', check=True, timeout=15)
        self.assertIsNotNone(leftover.poll())
        self.assertFalse(self.sidecar.exists())


if __name__ == "__main__":
    unittest.main()
