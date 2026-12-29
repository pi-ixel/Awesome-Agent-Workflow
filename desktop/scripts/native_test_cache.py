"""只复用可核验的原生测试程序，所有测试仍在本次检出上执行。"""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
from urllib.parse import urlencode


MAIN = "refs/heads/main"
WORKFLOW = ".github/workflows/desktop.yml"


def workflow_inputs(text):
    """保留全局配置、原生构建作业及它引用的两个 Rust 初始化步骤。"""
    parts = [r"\A.*?(?=^jobs:$)", r"^  native_build:\n.*?(?=^  native:$)",
             r"^        run: &start_rust \|\n.*?(?=^      - name:)",
             r"^        run: &finish_rust \|\n.*?(?=^      - name:)"]
    sections = [re.findall(pattern, text, re.M | re.S) for pattern in parts]
    if any(len(matches) != 1 for matches in sections):
        return text
    result = "\n".join(matches[0] for matches in sections)
    if set(re.findall(r"(?:^|\s)\*([\w-]+)", result)) != {"start_rust", "finish_rust"}:
        return text
    return result


def source_tree(root):
    # 直接读取编译机实际检出的文件。S 是稀疏检出排除项，工作流另按编译范围计算。
    index = subprocess.check_output(["git", "ls-files", "--stage", "-t", "-z"], cwd=root)
    digest = hashlib.sha256()
    required = {WORKFLOW, "desktop/src-tauri/Cargo.toml", "desktop/src-tauri/Cargo.lock",
                "desktop/src-tauri/build.rs", "desktop/scripts/native_test_cache.py",
                "desktop/scripts/build-native-tests.mjs", "desktop/scripts/ci-wry.py"}
    for entry in index.rstrip(b"\0").split(b"\0"):
        if entry.startswith(b"S "):
            continue
        meta, path = entry.split(b"\t", 1)
        name = path.decode("utf8")
        required.discard(name)
        if not meta.startswith(b"H 100") or not meta.endswith(b" 0"):
            raise ValueError(f"Unexpected native input: {name}")
        if name != WORKFLOW:
            digest.update(entry + b"\0" + hashlib.sha256((root / name).read_bytes()).digest())
    if required:
        raise ValueError(f"Missing native inputs: {sorted(required)}")
    return digest.digest()


def build_key(rustc, cargo, workspace, recipe, tree, env):
    names = {"IMAGEOS", "IMAGEVERSION", "RUNNER_OS", "RUNNER_ARCH", "RUSTFLAGS",
             "RUSTC", "RUSTC_WRAPPER", "RUSTUP_TOOLCHAIN", "CC", "CXX", "CFLAGS", "CXXFLAGS",
             "AAW_DESKTOP_UPDATE_PUBLIC_KEY", "AAW_DESKTOP_UPDATE_SERVER"}
    config = {k.upper(): v for k, v in env.items() if k.upper() in names or k.upper().startswith(
        ("CARGO_BUILD_", "CARGO_PROFILE_", "CARGO_TARGET_", "CARGO_INCREMENTAL",
         "CARGO_ENCODED_RUSTFLAGS", "TAURI_"))}
    data = [rustc.hex(), cargo.hex(), workspace, recipe, tree.hex(), config]
    return hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()


def cache_scopes(event, ref):
    # 非主线手动演练可在自己的分支上测量二次命中，普通 PR 和发版绝不读取演练缓存。
    if event == "workflow_dispatch" and ref.startswith("refs/heads/") and ref != MAIN:
        return [MAIN, ref], ref
    return [MAIN], MAIN if event == "push" and ref == MAIN else None


def exact_cache(rows, ref, prefix):
    if len(rows) == 1:
        row = rows[0]
        if (row["ref"] == ref and row["size_in_bytes"] > 0 and
                re.fullmatch(re.escape(prefix) + "[a-f0-9]{64}", row["key"])):
            return row["key"]
    return None


def lookup(ref, prefix):
    query = urlencode({"ref": ref, "key": prefix, "per_page": 2})
    path = f"repos/{os.environ['GITHUB_REPOSITORY']}/actions/caches?{query}"
    try:
        data = json.loads(subprocess.check_output(["gh", "api", path], timeout=10))
        if data["total_count"] == 1:
            return exact_cache(data["actions_caches"], ref, prefix)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError):
        print("Native cache unavailable, using a locked build")
    return None


def main():
    env = os.environ
    root = Path(env["GITHUB_WORKSPACE"])
    rustc = subprocess.check_output(["rustc", "-vV"]).replace(b"\r\n", b"\n")
    cargo = subprocess.check_output(["cargo", "-vV"])
    recipe = workflow_inputs((root / WORKFLOW).read_text("utf8"))
    key = build_key(rustc, cargo, str(root), recipe, source_tree(root), env)
    scopes, save = cache_scopes(env["GITHUB_EVENT_NAME"], env["GITHUB_REF"])
    prefix = f"desktop-native-v2-{key}-"
    restore = ""
    if env.get("RELEASE_CACHE") == "cold":
        save = None
    else:
        for ref in scopes:
            restore = lookup(ref, prefix)
            if restore:
                print(f"Found native build for {key} on {ref}")
                break
    with open(env["GITHUB_OUTPUT"], "a", encoding="utf8") as output:
        print(f"rust={hashlib.sha256(rustc).hexdigest()}", file=output)
        print(f"restore={restore or ''}", file=output)
        print(f"save={prefix if save and not restore else ''}", file=output)


if __name__ == "__main__":
    main()
