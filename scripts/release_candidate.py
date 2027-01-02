"""从可信的主线准备发版。只接受五个文件的版本替换和本版说明。"""

import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys


def git(*args):
    return subprocess.check_output(["git", *args])


def version(ref):
    # 迁移之前的版本只在 desktop/ 下有清单。根清单存在但无效时必须报错。
    path = "package.json" if git("ls-tree", ref, "--", "package.json") else "desktop/package.json"
    value = json.loads(git("show", f"{ref}:{path}"))["version"]
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)(?:\.(?:0|[1-9][0-9]*)){2}", value):
        raise ValueError("无效的 Desktop 版本")
    return value


def validate_head(base, head):
    if not re.fullmatch("[0-9a-f]{40}", head):
        raise ValueError("发版提交必须是完整 SHA")
    if git("show", "-s", "--format=%P", head).decode().strip() != base:
        raise ValueError("发版分支必须直接基于本次 main 提交")
    validate_tree(base, head)


def validate_tree(base, head):
    old, new = version(base), version(head)
    if tuple(map(int, new.split("."))) <= tuple(map(int, old.split("."))):
        raise ValueError("版本必须递增")
    note = f"release-notes/{new}.md"
    files = {
        "package.json": 1, "package-lock.json": 2,
        "src-tauri/tauri.conf.json": 1, "src-tauri/Cargo.toml": 1,
        "src-tauri/Cargo.lock": 1,
    }
    # 同时检查变更类型、完整路径和文件模式，拒绝额外文件、符号链接和子模块。
    changes = git("diff", "--no-renames", "--name-status", "-z", base, head).decode().split("\0")
    if dict(zip(changes[1::2], changes[::2])) != {**dict.fromkeys(files, "M"), note: "A"}:
        raise ValueError("发版提交中有额外修改或缺少必要文件")
    if any(not line.startswith(b"100644 blob ") for line in
           git("ls-tree", head, "--", *files, note).splitlines()):
        raise ValueError("只允许普通文件")
    source = f'"{old}"'.encode()
    for path, count in files.items():
        original = git("show", f"{base}:{path}")
        expected = original.replace(source, f'"{new}"'.encode())
        if original.count(source) != count or git("show", f"{head}:{path}") != expected:
            raise ValueError(f"{path} 并非只替换 Desktop 版本")
    if not git("show", f"{head}:{note}").startswith(f"# AAW Desktop {new}\n".encode()):
        raise ValueError("请核对发布说明版本")


def candidate_key(ref, env=os.environ):
    # 压缩合并会改变提交 SHA，但不得改变任何源文件、编译时更新公钥或服务地址。
    tree = git("rev-parse", f"{ref}^{{tree}}").strip().decode()
    values = [tree, env.get("AAW_DESKTOP_UPDATE_PUBLIC_KEY", ""),
              env.get("AAW_DESKTOP_UPDATE_SERVER", ""), env.get("PROFILE", "local-size")]
    return hashlib.sha256(json.dumps(values).encode()).hexdigest()


if __name__ == "__main__":
    if len(sys.argv) == 3 and sys.argv[1] == "--version-at":
        print(version(sys.argv[2]))
        sys.exit(0)
    sha = os.environ["GITHUB_SHA"]
    if os.environ["GITHUB_EVENT_NAME"] == "pull_request":
        try:
            validate_tree(os.environ["BASE"], sha)
        except (ValueError, KeyError, subprocess.CalledProcessError):
            print("false")
        else:
            print("true")
        sys.exit(0)
    head = os.environ.get("RELEASE_HEAD", "")
    if head:
        if (os.environ["GITHUB_REF"] != "refs/heads/main"
                or os.environ["GITHUB_EVENT_NAME"] != "workflow_dispatch"
                or os.environ["PROFILE"] != "local-size"):
            sys.exit("预构建必须在 main 以 local-size 运行")
        validate_head(sha, head)
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf8") as out:
        print(f"head={head}", file=out)
        print(f"key={candidate_key(head or sha)}", file=out)
