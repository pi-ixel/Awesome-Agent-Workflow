import unittest

from verify_native_jobs import verify


class NativeJobsTest(unittest.TestCase):
    def setUp(self):
        self.sha, self.exe = "a" * 40, "b" * 64
        self.jobs = []
        self.artifacts = []
        for i, group in enumerate(["unit", "editing", "navigation", "composer"]):
            names = ["Native Rust tests", "Check code intelligence architecture"] if i == 0 else [
                "Run native workbench on this checkout", "Retain validated workbench evidence"]
            if group == "composer":
                names.append("Check CodeAgent history recovery")
            self.jobs.append(dict(id=i + 1, name=f"Check native ({group})", run_attempt=1,
                                  runner_id=i + 11, head_sha=self.sha, started_at="start",
                                  completed_at="end", conclusion="success",
                                  steps=[dict(name=s, conclusion="success")
                                         for s in ["Verify exact native executable", *names]]))
            if i:
                name = f"workbench-20-1-{self.sha}-{group}-{self.exe}-{'d' * 64}"
                self.artifacts.append(dict(name=name, expired=False, size_in_bytes=1))

    def check(self):
        verify(self.jobs, self.artifacts, "20", self.sha, self.exe)

    def test_history_must_succeed_in_the_same_composer_job(self):
        self.check()
        for result in ("skipped", "failure", "cancelled"):
            self.jobs[-1]["steps"][-1]["conclusion"] = result
            with self.assertRaises(ValueError):
                self.check()
        self.jobs[-1]["steps"].pop()
        with self.assertRaises(ValueError):
            self.check()

    def test_only_identical_replayed_jobs_use_the_original_upload(self):
        self.check()
        self.jobs.append(dict(self.jobs[2], id=40, run_attempt=2))
        self.check()
        for changed in [dict(conclusion="failure"), dict(started_at="later"),
                        dict(steps=self.jobs[2]["steps"][:2]), dict(runner_id=90)]:
            self.jobs[-1] = dict(self.jobs[2], id=41, run_attempt=2, **changed)
            with self.assertRaises(ValueError):
                self.check()

    def test_wrong_bundle_executable_missing_and_expired_receipts_fail(self):
        with self.assertRaises(ValueError):
            verify(self.jobs, self.artifacts, "20", self.sha, "a" * 64)
        last = self.artifacts.pop()
        with self.assertRaises(ValueError):
            self.check()
        self.artifacts.append(dict(last, expired=True))
        with self.assertRaises(ValueError):
            self.check()
        self.artifacts[-1] = dict(last, name=last["name"][:-1] + "a")
        with self.assertRaises(ValueError):
            self.check()
        self.artifacts[-1] = last
        self.jobs[0]["steps"].pop()
        with self.assertRaises(ValueError):
            self.check()
