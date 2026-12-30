import unittest
from pathlib import Path

from native_test_cache import build_key, cache_scopes, exact_cache, workflow_inputs


WORKFLOW = (Path(__file__).resolve().parents[2] / ".github/workflows/desktop.yml").read_text("utf8")
MAIN = "refs/heads/main"


class NativeTestCache(unittest.TestCase):
    def test_only_native_compilation_and_shared_setup_affect_the_workflow_key(self):
        original = workflow_inputs(WORKFLOW)
        for word in ("Verify Desktop UI in Edge", "Validate Desktop version and tag",
                     "Check code intelligence architecture", "Stage downloads and SHA256 checksums"):
            self.assertIn(word, WORKFLOW)
            self.assertEqual(original, workflow_inputs(WORKFLOW.replace(word, word + " changed")))
        for word in ("CARGO_PROFILE_DEV_DEBUG", "rustup toolchain install stable", "rustup default stable",
                     "TAURI_CONFIG", "scripts/build-native-tests.mjs", "windows-2022"):
            self.assertIn(word, WORKFLOW)
            self.assertNotEqual(original, workflow_inputs(WORKFLOW.replace(word, word + " changed")))
        # 不能识别的工作流结构只能扩大失效范围。
        changed = WORKFLOW.replace("&start_rust", "&another")
        self.assertEqual(workflow_inputs(changed), changed)

    def test_toolchain_path_source_and_environment_are_bound(self):
        args = [b"compiler", b"cargo", "D:/desktop", "workflow", b"tree", {"RUSTFLAGS": "a"}]
        key = build_key(*args)
        for i, replacement in enumerate([b"rust2", b"cargo2", "E:/desktop", "tauri", b"asset", {"RUSTFLAGS": "b"}]):
            self.assertNotEqual(key, build_key(*args[:i], replacement, *args[i+1:]))
        for name in ["AAW_DESKTOP_UPDATE_PUBLIC_KEY", "AAW_DESKTOP_UPDATE_SERVER", "TAURI_CONFIG",
                     "CARGO_PROFILE_DEV_DEBUG", "CARGO_TARGET_X86_64_PC_WINDOWS_MSVC_RUSTFLAGS", "ImageVersion"]:
            self.assertNotEqual(key, build_key(*args[:-1], {**args[-1], name: "changed"}))
        self.assertEqual(key, build_key(*args[:-1], {**args[-1], "GITHUB_RUN_ID": "9"}))

    def test_only_main_is_shared_and_pr_misses_are_run_local(self):
        self.assertEqual(cache_scopes("pull_request", "refs/pull/11/merge"), ([MAIN], None))
        self.assertEqual(cache_scopes("push", MAIN), ([MAIN], MAIN))
        self.assertEqual(cache_scopes("push", "refs/tags/desktop-v1.2.3"), ([MAIN], None))
        self.assertEqual(cache_scopes("workflow_dispatch", MAIN), ([MAIN], None))
        branch = "refs/heads/ci-test"
        self.assertEqual(cache_scopes("workflow_dispatch", branch), ([MAIN, branch], branch))

    def test_only_one_complete_digest_from_the_expected_ref_can_be_restored(self):
        prefix = "desktop-native-v2-" + "a" * 64 + "-"
        entry = {"ref": MAIN, "key": prefix + "b" * 64, "size_in_bytes": 12}
        self.assertEqual(exact_cache([entry], MAIN, prefix), entry["key"])
        for rows in ([], [entry, entry], [dict(entry, ref="refs/pull/42/merge")],
                     [dict(entry, key=entry["key"] + "-extra")], [dict(entry, key=prefix)],
                     [dict(entry, size_in_bytes=0)], [dict(entry, key=prefix + "z" * 64)]):
            self.assertIsNone(exact_cache(rows, MAIN, prefix))
