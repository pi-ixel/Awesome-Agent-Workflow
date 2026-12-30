import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from threading import Barrier
from unittest.mock import call, patch

import publish_desktop as release


class Publish(unittest.TestCase):
    def test_one_bad_download_fails_the_whole_draft(self):
        def gh(*args, **options):
            if args[0] == "api":
                options["stdout"].write(b"bad" if args[1].endswith("/2") else b"ok")
            return SimpleNamespace(stdout="42")

        info = {"draft": True, "assets": [{"name": "a", "id": 1}, {"name": "b", "id": 2}]}
        with (
            TemporaryDirectory() as folder,
            patch.object(release, "gh", gh),
            patch.object(release, "api", return_value=info),
        ):
            files = [Path(folder) / name for name in ("a", "b")]
            for path in files:
                path.write_bytes(b"ok")
            with self.assertRaisesRegex(RuntimeError, "Release asset mismatch: b"):
                release.stage("test", files, [])

    def test_stage_both_before_publishing_in_order(self):
        ready = Barrier(2)

        def stage(tag):
            ready.wait(timeout=5)
            return (tag, True)

        with patch.object(release, "stage", stage), patch.object(release, "publish") as publish:
            release.stage_and_publish(("aux",), ("main",))
            publish.assert_called_once_with(("aux", True), ("main", True))

    def test_failed_stage_never_publishes(self):
        for failed in ("aux", "main"):
            def stage(tag):
                if tag == failed:
                    raise RuntimeError("asset mismatch")
                return tag, True

            with patch.object(release, "stage", stage), patch.object(release, "publish") as publish:
                with self.assertRaisesRegex(RuntimeError, "asset mismatch"):
                    release.stage_and_publish(("aux",), ("main",))
                publish.assert_not_called()

    def test_second_failure_unpublishes_only_new_auxiliary_release(self):
        for new, draft in [(True, True), (True, False), (False, True)]:
            with (
                patch.object(release, "api", return_value={"draft": draft}),
                patch.object(release, "set_draft") as edit,
            ):
                edit.side_effect = lambda rid, flag: (
                    self.fail("formal failed") if rid == "main" else None
                )
                with self.assertRaisesRegex(AssertionError, "formal failed"):
                    release.publish(("aux", new), ("main", True))
                expected = [call("aux", False)] if new else []
                expected.append(call("main", False))
                if new and draft:
                    expected.append(call("aux", True))
                self.assertEqual(edit.call_args_list, expected)

    def test_retry_completed_pair_does_nothing(self):
        with patch.object(release, "set_draft") as edit:
            release.publish(("aux", False), ("main", False))
            edit.assert_not_called()


if __name__ == "__main__":
    unittest.main()
