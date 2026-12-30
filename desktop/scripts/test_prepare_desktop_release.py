"""校验预构建与演练边界，测试过程不访问 GitHub。"""
import io
import unittest
from unittest.mock import patch

from prepare_desktop_release import check_artifact, check_run, dispatch, main


class PrepareTest(unittest.TestCase):
    base = "a" * 40
    run_info = dict(head_sha=base, head_branch="main", event="workflow_dispatch",
                    path=".github/workflows/desktop.yml", status="completed",
                    conclusion="success", id=42, run_attempt=2)
    artifact = dict(name="desktop-prepared-" + "b" * 64 + "-42-2",
                    expired=False, size_in_bytes=100, id=13, digest="sha256:" + "a" * 64)
    head = "c" * 40
    proof = dict(artifact, id=14, name=f"desktop-proof-42-2-{head}-13-{'a' * 64}")

    @patch("prepare_desktop_release.validate_head")
    @patch("prepare_desktop_release.git", return_value=b"tree")
    @patch("prepare_desktop_release.api")
    def test_resume_only_revalidates_on_main_and_rejects_drift(self, api, git, validate):
        before = dict(sha=self.base)
        tree = dict(commit=dict(tree=dict(sha="tree")))
        verified = dict(artifacts=[dict(self.artifact, name="desktop-rehearsal-42-2")])
        start = [before, tree, dict(workflow_run_id=42)]
        for tail, error in [([self.run_info, verified, before], None),
                            ([self.run_info, verified, dict(sha="d"*40)], "主线已经更新"),
                            ([dict(self.run_info, conclusion="failure")], "工作流未通过"),
                            ([self.run_info, dict(artifacts=[self.artifact])], "候选包")]:
            api.reset_mock()
            api.side_effect = start + tail
            with patch("sys.argv", ["prepare", self.head, "--resume"]):
                if error:
                    with self.assertRaisesRegex(ValueError, error):
                        main()
                else:
                    with patch("sys.stdout", new_callable=io.StringIO) as output:
                        main()
                    self.assertIn("候选包已就绪", output.getvalue())
            validate.assert_called_with(self.base, self.head)
            calls = [c.args for c in api.call_args_list if c.args[0].endswith("/dispatches")]
            self.assertEqual(len(calls), 1)
            self.assertIn("ref=main", calls[0])
            self.assertIn("inputs[verify_prepared]=true", calls[0])
            self.assertIn(f"inputs[release_head]={self.head}", calls[0])

    def test_only_exact_verified_outputs(self):
        check_run(self.run_info, self.base)
        check_artifact(self.run_info, [self.artifact, self.proof], self.head)
        with self.assertRaises(ValueError):
            check_artifact(self.run_info, [self.artifact], self.head)
        with self.assertRaises(ValueError):
            check_artifact(self.run_info, [self.artifact, self.proof], "d" * 40)
        for field, value in dict(head_sha="other", head_branch="other",
                                 event="pull_request", path="other", conclusion="failure").items():
            with self.assertRaises(ValueError):
                check_run({**self.run_info, field: value}, self.base)
        for fault in [dict(expired=True), dict(size_in_bytes=0),
                      dict(name=self.artifact["name"][:-1] + "1"),
                      dict(name="desktop-rehearsal-42-2")]:
            with self.assertRaises(ValueError):
                check_artifact(self.run_info, [{**self.artifact, **fault}, self.proof], self.head)
        with self.assertRaises(ValueError):
            check_artifact(self.run_info, [self.artifact], self.head, True)

    @patch("prepare_desktop_release.api")
    def test_rehearsal_never_writes_tags(self, api):
        api.side_effect = [dict(workflow_run_id=42), self.run_info,
                           dict(artifacts=[{**self.artifact, "name": "desktop-rehearsal-42-2"}])]
        dispatch(self.base, "c" * 40, True)
        self.assertEqual([c.args[0] for c in api.call_args_list], [
            "actions/workflows/desktop.yml/dispatches", "actions/runs/42",
            "actions/runs/42/artifacts"])
        self.assertIn("inputs[verify_prepared]=true", api.call_args_list[0].args)
        self.assertIn("ref=main", api.call_args_list[0].args)
