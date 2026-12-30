import unittest

from slides_build_key import build_key


class SlidesKey(unittest.TestCase):
    def test_only_standalone_verifiers_are_excluded(self):
        entries = (b"040000 tree a\tsrc\0" b"040000 tree b\tvendor\0"
                   b"100644 blob c\tCargo.lock\0" b"100644 blob d\tCargo.toml\0"
                   b"100644 blob e\tshape-presets.json\0")
        key = build_key(entries)
        for revision in (b"old", b"new"):
            driver = b"100644 blob " + revision + b"\tverify-history-perf.cjs\0"
            self.assertEqual(key, build_key(entries + driver))
        for entry in entries.rstrip(b"\0").split(b"\0"):
            changed = entry.replace(b"\t", b"0\t")
            self.assertNotEqual(key, build_key(entries.replace(entry, changed)))
        with self.assertRaises(ValueError):
            build_key(entries.replace(b"\tsrc", b"\tmissing"))
