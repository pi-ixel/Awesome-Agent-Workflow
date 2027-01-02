import tempfile
from pathlib import Path
import unittest
from unittest.mock import patch

from delta_verifier import prepare_verifier


class DeltaVerifierTest(unittest.TestCase):
    def test_manifest_binary_and_receipt_must_all_match(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            cache = root / "cache"
            manifest = root / "assets.rs"
            manifest.write_bytes(b"first")
            target = root / "target"
            exe = target / "release" / "verify-resources.exe"

            def build(args, env, check):
                self.assertTrue(check)
                self.assertIn("--locked", args)
                self.assertEqual(env["AAW_DELTA_ASSETS"], str(manifest))
                exe.parent.mkdir(parents=True, exist_ok=True)
                exe.write_bytes(b"checked " + manifest.read_bytes())

            with patch("delta_verifier.subprocess.run", side_effect=build) as cargo:
                prepare_verifier(manifest, target, cache)
                exe.unlink()
                prepare_verifier(manifest, target, cache)
                self.assertEqual(exe.read_bytes(), b"checked first")
                self.assertEqual(cargo.call_count, 1)
                manifest.write_bytes(b"second")
                prepare_verifier(manifest, target, cache)
                self.assertEqual(exe.read_bytes(), b"checked second")
                (cache / exe.name).write_bytes(b"corrupt")
                prepare_verifier(manifest, target, cache)
                (cache / "receipt.txt").unlink()
                prepare_verifier(manifest, target, cache)
                prepare_verifier(manifest, target, None)
                self.assertEqual(cargo.call_count, 5)
