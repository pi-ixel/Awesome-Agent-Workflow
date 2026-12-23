import unittest
from unittest.mock import call, patch

import publish_desktop as release


class Publish(unittest.TestCase):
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
