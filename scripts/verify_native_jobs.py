"""Check all four native jobs and the original uploads on partial reruns."""

import json
import os
import re
import subprocess


def original_attempt(jobs, group, steps):
    matches = [j for j in jobs if j["name"] == f"Check native ({group})"]
    last = max(matches, key=lambda job: job["id"])
    identity = ["runner_id", "head_sha", "started_at", "completed_at", "steps"]
    done = {s["name"] for s in last["steps"] if s["conclusion"] == "success"}
    if (last["conclusion"] != "success" or not all(last[key] for key in identity)
            or not steps.issubset(done)):
        raise ValueError(f"Missing or unsuccessful native checks for {group}")
    # Partial retries may copy successful jobs. Never borrow evidence from a different execution.
    return min(job["run_attempt"] for job in matches
               if job["conclusion"] == "success" and all(job[k] == last[k] for k in identity))


def verify(jobs, artifacts, run, candidate, executable):
    if not re.fullmatch("[0-9a-f]{40}", candidate) or not re.fullmatch("[0-9a-f]{64}", executable):
        raise ValueError("Missing native build identity")
    common = {"Verify exact native executable"}
    original_attempt(jobs, "unit", common | {"Native Rust tests", "Check code intelligence architecture"})
    bundles = set()
    for group in ["editing", "navigation", "composer"]:
        required = common | {"Run native workbench on this checkout", "Retain validated workbench evidence"}
        if group == "composer":
            required.add("Check CodeAgent history recovery")
        attempt = original_attempt(jobs, group, required)
        prefix = f"workbench-{run}-{attempt}-{candidate}-{group}-{executable}-"
        receipts = [a for a in artifacts if a["name"].startswith(prefix)]
        if len(receipts) != 1 or receipts[0]["expired"] or receipts[0]["size_in_bytes"] <= 0:
            raise ValueError(f"Missing unique live receipt for {group}")
        bundle = receipts[0]["name"].removeprefix(prefix)
        if not re.fullmatch("[0-9a-f]{64}", bundle):
            raise ValueError("Invalid workbench bundle digest")
        bundles.add(bundle)
    if len(bundles) != 1:
        raise ValueError("Workbench groups tested different bundles")


def main():
    run = os.environ["GITHUB_RUN_ID"]
    path = f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/runs/{run}"

    def read(field, options=""):
        pages = subprocess.check_output(["gh", "api", "--paginate", "--slurp",
                                         f"{path}/{field}?per_page=100{options}"])
        return [item for page in json.loads(pages) for item in page[field]]

    verify(read("jobs", "&filter=all"), read("artifacts"), run,
           os.environ["CANDIDATE"], os.environ["WORKBENCH_EXE_SHA"])


if __name__ == "__main__":
    main()
