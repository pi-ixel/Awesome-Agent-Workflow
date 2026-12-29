"""Only a successful main run can bind native evidence to an exact package."""

from copy import deepcopy
import unittest

from release_evidence import find_candidate, proof_name


class ReleaseEvidenceTest(unittest.TestCase):
    def setUp(self):
        self.repo = "owner/repo"
        self.base, self.head, self.key = "b" * 40, "c" * 40, "a" * 64
        self.run = dict(id=31, run_attempt=2, status="completed", conclusion="success",
                        head_branch="main", head_sha=self.base, event="workflow_dispatch",
                        path=".github/workflows/desktop.yml",
                        head_repository={"full_name": self.repo})
        self.package = dict(id=45, name=f"desktop-prepared-{self.key}-31-2", expired=False,
                            size_in_bytes=5000, digest="sha256:" + "d" * 64)
        self.proof = dict(self.package, id=46, size_in_bytes=450,
                          name=proof_name(31, 2, self.head, 45, self.package["digest"]))
        self.artifacts = [self.package, self.proof]

    def match(self, prepared=True, head=None):
        def api(path):
            if path.startswith("actions/workflows/desktop.yml/runs?"):
                return {"workflow_runs": [self.run]}
            self.assertEqual(path, "actions/runs/31/artifacts?per_page=100")
            return {"artifacts": self.artifacts}
        return find_candidate(api, self.repo, self.base, self.key, prepared, self.head if head is None else head)

    def test_prepared_candidate_and_squashed_commit(self):
        self.assertEqual(self.match(), (31, 45))
        self.assertEqual(self.match(head=""), (31, 45))  # Squash on main still requires the exact tree.
        self.assertIsNone(self.match(head="f" * 40))
        self.assertIsNone(self.match(prepared=False))
        self.run.update(event="push")
        self.package.update(name=f"desktop-windows-x64-{self.key}-31-2")
        self.proof.update(name=proof_name(31, 2, self.base, 45, self.package["digest"]))
        self.assertEqual(self.match(prepared=False, head=self.base), (31, 45))
        self.assertIsNone(self.match())
        self.run.update(event="workflow_dispatch")
        self.assertEqual(self.match(prepared=False, head=self.base), (31, 45))
        self.assertIsNone(self.match(prepared=False, head=self.head))

    def test_ordinary_pr_or_old_run_is_never_a_source(self):
        for field, value in dict(head_repository={"full_name": "fork/repo"}, head_branch="feature",
                                 path="other.yml", status="in_progress", conclusion="failure",
                                 event="pull_request", head_sha=self.head, run_attempt=3).items():
            with self.subTest(field=field):
                saved = self.run.copy()
                self.run[field] = value
                self.assertIsNone(self.match())
                self.run = saved

    def test_missing_stale_ambiguous_or_replaced_artifacts_do_not_match(self):
        for item in (0, 1):
            for field, value in dict(expired=True, size_in_bytes=0, digest="unknown", name="wrong").items():
                with self.subTest(item=item, field=field):
                    saved = deepcopy(self.artifacts)
                    self.artifacts[item][field] = value
                    self.assertIsNone(self.match())
                    self.artifacts = saved
        for change in (dict(id=77), dict(digest="sha256:" + "9" * 64),
                       dict(name=f"desktop-prepared-{'0' * 64}-31-2")):
            with self.subTest(change=change):
                self.artifacts = [dict(self.package, **change), self.proof]
                self.assertIsNone(self.match())
        for pair in ([self.package], [self.proof], [self.package, self.proof, self.proof]):
            self.artifacts = pair
            self.assertIsNone(self.match())
