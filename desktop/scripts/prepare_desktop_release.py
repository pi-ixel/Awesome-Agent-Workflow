"""提前验证已推送的版本提交。只在 main 调度工作流，不合入、不打标签。"""

import argparse
import json
import re
import subprocess
import sys
import time

from release_candidate import git, validate_head
from release_evidence import has_proof

REPO = "pi-ixel/Awesome-Agent-Workflow"


def api(endpoint, *args):
    return json.loads(subprocess.check_output(
        ["gh", "api", f"repos/{REPO}/{endpoint}", *args]
    ))


def check_run(run, base):
    if (run["head_sha"] != base or run["head_branch"] != "main"
            or run["event"] != "workflow_dispatch"
            or run["path"] != ".github/workflows/desktop.yml"):
        raise ValueError("工作流与发版基线不匹配")
    if run["status"] == "completed" and run["conclusion"] != "success":
        raise ValueError("工作流未通过，请在 Actions 查看具体原因")


def check_artifact(run, artifacts, head, rehearsal=False):
    suffix = f'-{run["id"]}-{run["run_attempt"]}'
    prefix = "desktop-prepared-" if not rehearsal else "desktop-rehearsal"
    expected = prefix + ("[0-9a-f]{64}" if not rehearsal else "") + suffix
    matched = [a for a in artifacts if not a["expired"] and a["size_in_bytes"] > 0
               and re.fullmatch(expected, a["name"])]
    if len(matched) != 1:
        raise ValueError("缺少唯一且未过期的候选包")
    if not rehearsal and (not head or not has_proof(artifacts, run["id"], run["run_attempt"], head, matched[0])):
        raise ValueError("候选包与本次实机验收凭据不匹配")
    return matched[0]


def dispatch(base, head, rehearsal=False):
    start = time.monotonic()
    result = api("actions/workflows/desktop.yml/dispatches",
                 "-f", "ref=main", "-f", f"inputs[release_head]={head}",
                 "-f", f"inputs[verify_prepared]={str(rehearsal).lower()}",
                 "-F", "return_run_details=true")
    run_id = result["workflow_run_id"]
    print(f"https://github.com/{REPO}/actions/runs/{run_id}", flush=True)
    path = f"actions/runs/{run_id}"
    while True:
        run = api(path)
        check_run(run, base)
        if run["status"] == "completed":
            break
        if time.monotonic() - start > 3600:
            raise TimeoutError("等待候选包超时")
        time.sleep(5)
    artifact = check_artifact(run, api(path + "/artifacts")["artifacts"], head, rehearsal)
    print(artifact["name"], f"{time.monotonic() - start:.1f}s", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("head", help="已推送到本仓库的单个发版提交完整 SHA")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--rehearse", action="store_true", help="预构建后演练复用与校验")
    mode.add_argument("--resume", action="store_true", help="仅在 main 重新核验既有候选包，未命中则失败")
    args = parser.parse_args()
    base = api("commits/main")["sha"]
    validate_head(base, args.head)
    if api("commits/" + args.head)["commit"]["tree"]["sha"] != git(
            "rev-parse", args.head + "^{tree}").decode().strip():
        raise ValueError("远程发版树不一致")
    if not args.resume:
        dispatch(base, args.head)
    if args.rehearse or args.resume:
        dispatch(base, args.head, True)
    if api("commits/main")["sha"] != base:
        raise ValueError("主线已经更新，请基于最新 main 重新准备发版")
    print("候选包已就绪，可以为该提交创建版本 PR。")


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    main()
