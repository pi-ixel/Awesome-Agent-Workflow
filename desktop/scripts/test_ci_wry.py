import importlib.util
import os
from pathlib import Path
import tempfile
import unittest


spec = importlib.util.spec_from_file_location("ci_wry", Path(__file__).with_name("ci-wry.py"))
ci = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ci)


class WryCache(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.source = self.root / "vendor/runtime.rs"
        self.source.parent.mkdir()
        self.source.write_bytes(b"first")
        ci.prepare(self.root)

    def test_identical_checkout_recovers_original_mtime(self):
        original = self.source.stat().st_mtime_ns
        os.utime(self.source, (1000000000, 1000000000))
        ci.prepare(self.root)
        self.assertEqual(self.source.stat().st_mtime_ns, original)

    def test_rejects_changed_content_before_changing_mtime(self):
        self.source.write_bytes(b"other")
        os.utime(self.source, (1000000000, 1000000000))
        with self.assertRaises(ValueError):
            ci.prepare(self.root)
        self.assertEqual(self.source.stat().st_mtime_ns, 10**18)

    def test_rejects_new_input(self):
        (self.source.parent / "extra.rs").touch()
        with self.assertRaises(ValueError):
            ci.prepare(self.root)
