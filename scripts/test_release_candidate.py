"""用临时 Git 仓库回归发布产物复用条件。"""

import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from release_candidate import candidate_key, git, validate_head, version


class ReleaseCandidateTest(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(tmp.name)
        git("init", "-q")
        git("config", "user.name", "test")
        git("config", "user.email", "test@example.invalid")
        git("config", "core.autocrlf", "false")
        git("config", "commit.gpgsign", "false")
        self.root = Path(".")
        (self.root / "src-tauri").mkdir(parents=True)
        (self.root / "release-notes").mkdir()
        self.version("0.1.99")
        self.base = self.commit("base")
        self.version("0.1.100")
        self.note = self.root / "release-notes/0.1.100.md"
        self.note.write_bytes(b"# AAW Desktop 0.1.100\n")
        self.head = self.commit("prepare")

    def version(self, version):
        for path in ["package.json", "src-tauri/tauri.conf.json",
                     "src-tauri/Cargo.lock", "src-tauri/Cargo.toml"]:
            (self.root / path).write_text('{"version":"' + version + '"}', encoding="utf8")
        (self.root / "package-lock.json").write_text(f'"{version}" "{version}"', encoding="utf8")

    def commit(self, message):
        git("add", ".")
        git("commit", "-qm", message)
        return git("rev-parse", "HEAD").decode().strip()

    def test_read_pre_migration_version_without_accepting_a_corrupt_root(self):
        Path("desktop").mkdir()
        Path("package.json").rename("desktop/package.json")
        legacy = self.commit("legacy layout")
        self.assertEqual(version(legacy), "0.1.100")
        self.assertEqual(version(self.base), "0.1.99")
        Path("package.json").write_text('{"version":"bad"}', encoding="utf8")
        with self.assertRaises(ValueError):
            version(self.commit("bad root"))
        with self.assertRaises(ValueError):
            validate_head(self.head, legacy)

    def test_squash_matches_but_changed_inputs_never_do(self):
        validate_head(self.base, self.head)
        key = candidate_key(self.head)
        git("reset", "--soft", self.base)
        merged = self.commit("squash")
        self.assertNotEqual(self.head, merged)
        self.assertEqual(candidate_key(merged), key)
        for name in ["AAW_DESKTOP_UPDATE_SERVER", "AAW_DESKTOP_UPDATE_PUBLIC_KEY", "PROFILE"]:
            self.assertNotEqual(candidate_key(merged, {name: "other"}), key)
        self.note.write_bytes(b"# AAW Desktop 0.1.100\nchanged")
        changed = self.commit("change note")
        self.assertNotEqual(candidate_key(changed), key)
        with self.assertRaises(ValueError):
            validate_head(self.base, changed)

    def test_dependency_only_change_cannot_skip_the_matrix(self):
        git("switch", "-q", "--detach", self.base)
        lock = self.root / "package-lock.json"
        lock.write_bytes(b'"0.1.99" "0.1.99" {"version":"1.2.3"}')
        with self.assertRaises(ValueError):
            validate_head(self.base, self.commit("change only a dependency"))

    def test_refuses_other_changes_and_non_sha_refs(self):
        for name in ["HEAD", self.head[:10], "--help"]:
            with self.assertRaises(ValueError):
                validate_head(self.base, name)
        git("reset", "--soft", self.base)
        (self.root / "src-tauri/Cargo.toml").write_bytes(b'{"version":"0.1.100","extra":1}')
        with self.assertRaises(ValueError):
            validate_head(self.base, self.commit("changed configuration"))
        git("reset", "--soft", self.base)
        self.version("0.1.100")
        Path("extra").write_bytes(b"unrelated")
        with self.assertRaises(ValueError):
            validate_head(self.base, self.commit("changed unrelated file"))
