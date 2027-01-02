"""Find one exact package certified by Desktop Windows on main. No PR artifacts."""

import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import urlencode

from release_candidate import candidate_key


def proof_name(run, attempt, commit, artifact, digest):
    return f"desktop-proof-{run}-{attempt}-{commit}-{artifact}-{digest.removeprefix('sha256:')}"


def usable(artifact):
    return (artifact["expired"] is False and artifact["size_in_bytes"] > 0
            and re.fullmatch("sha256:[0-9a-f]{64}", artifact.get("digest") or ""))


def has_proof(artifacts, run, attempt, head, package):
    # A squash commit has a different SHA. The caller still matches the complete Git tree key.
    if head and not re.fullmatch("[0-9a-f]{40}", head):
        return False
    if not usable(package):
        return False
    proof = proof_name(run, attempt, head or "[0-9a-f]{40}", package["id"], package["digest"])
    receipts = [a for a in artifacts if a["name"].startswith(f"desktop-proof-{run}-{attempt}-")]
    return (len(receipts) == 1 and re.fullmatch(proof, receipts[0]["name"]) is not None
            and bool(usable(receipts[0])))


def find_candidate(api, repo, base, key, prepared, head):
    """The base identifies the issuing main run. The key binds the entire tree and build configuration."""
    if not re.fullmatch("[0-9a-f]{40}", base) or not re.fullmatch("[0-9a-f]{64}", key):
        return None
    if not prepared and head != base:
        return None
    events = {"workflow_dispatch"} if prepared else {"push", "workflow_dispatch"}
    query = urlencode(dict(branch="main", status="success", head_sha=base))
    runs = api("actions/workflows/desktop.yml/runs?" + query)["workflow_runs"]
    for run in runs:
        if not (run["event"] in events and run["status"] == "completed" and run["conclusion"] == "success"
                and run["path"] == ".github/workflows/desktop.yml" and run["head_branch"] == "main"
                and run["head_sha"] == base and (run.get("head_repository") or {}).get("full_name") == repo):
            continue
        rid, attempt = run["id"], run["run_attempt"]
        prefix = "desktop-prepared" if prepared else "desktop-windows-x64"
        name = f"{prefix}-{key}-{rid}-{attempt}"
        artifacts = api(f"actions/runs/{rid}/artifacts?per_page=100")["artifacts"]
        matches = [a for a in artifacts if a["name"] == name]
        if not matches:
            continue
        if len(matches) == 1 and has_proof(artifacts, rid, attempt, head, matches[0]):
            return rid, matches[0]["id"]
        return None
    return None


def main(env):
    repo = env["GITHUB_REPOSITORY"]

    def api(path):
        return json.loads(subprocess.check_output(["gh", "api", f"repos/{repo}/{path}"], timeout=15))

    prepared = env["GITHUB_REF_TYPE"] != "tag"
    base = env["BEFORE"] if prepared else env["GITHUB_SHA"]
    head = env["SOURCE_HEAD"] if prepared else base
    if env["GITHUB_EVENT_NAME"] in ("pull_request", "workflow_dispatch") and not head:
        return
    key = candidate_key(head if env["GITHUB_EVENT_NAME"] == "workflow_dispatch" else env["GITHUB_SHA"], env)
    try:
        match = find_candidate(api, repo, base, key, prepared, head)
    except (subprocess.SubprocessError, KeyError, ValueError, TypeError):
        print("::notice::Unable to validate the release evidence. Running the checks locally in CI.")
        return
    if match:
        rid, artifact = match
        print(f"Verified main package {artifact} and workbench proof from run {rid}, inputs {key}")
        with Path(env["GITHUB_OUTPUT"]).open("a", encoding="utf8") as out:
            print(f"run_id={rid}\nartifact_id={artifact}", file=out)


if __name__ == "__main__":
    main(os.environ)
