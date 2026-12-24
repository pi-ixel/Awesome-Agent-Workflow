"""Publish two verified release drafts. Never delete or replace a public asset."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import os
import subprocess
import tempfile
from pathlib import Path


def gh(*args, **kw):
    return subprocess.run(["gh", *args], check=True, **kw)


def api(endpoint, *args):
    result = gh(
        "api", "repos/{owner}/{repo}/releases" + endpoint, *args, capture_output=True
    )
    return json.loads(result.stdout)


def stage(tag, paths, flags):
    def lookup():
        return (
            "/"
            + gh(
                "release",
                "view",
                tag,
                "--json",
                "databaseId",
                "--jq",
                ".databaseId",
                capture_output=True,
                text=True,
            ).stdout.strip()
        )

    try:
        rid = lookup()
    except subprocess.CalledProcessError:
        gh("release", "create", tag, "--draft", "--latest=false", *flags)
        rid = lookup()
    info = api(rid)
    if info["draft"]:
        gh("release", "upload", tag, *paths, "--clobber")
        info = api(rid)
    assets = {a["name"]: a for a in info["assets"]}
    if set(assets) != {p.name for p in paths}:
        raise RuntimeError(f"Unexpected assets for {tag}")

    def verify(path):
        with tempfile.TemporaryFile() as remote, path.open("rb") as local:
            gh(
                "api",
                f"repos/{{owner}}/{{repo}}/releases/assets/{assets[path.name]['id']}",
                "-H",
                "Accept: application/octet-stream",
                stdout=remote,
            )
            remote.seek(0)
            if (
                hashlib.file_digest(remote, "sha256").digest()
                != hashlib.file_digest(local, "sha256").digest()
            ):
                raise RuntimeError(f"Release asset mismatch: {path.name}")

    # 每个文件仍独立回读并逐字节计算摘要，任意一项失败都不能发布。
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(verify, paths))
    return rid, info["draft"]


def set_draft(rid, draft):
    response = api(
        rid,
        "-X",
        "PATCH",
        "-F",
        "draft=" + str(draft).lower(),
        "-f",
        "make_latest=false",
    )
    if response["draft"] != draft:
        raise RuntimeError("Unexpected release status")


def publish(pair, formal):
    aux, new_aux = pair
    main, new_main = formal
    try:
        if new_aux:
            set_draft(aux, False)
        if new_main:
            set_draft(main, False)
    except Exception:
        # A lost PATCH response can also mean the formal release already succeeded.
        if new_aux and new_main and api(main)["draft"]:
            set_draft(aux, True)
        raise


def stage_and_publish(auxiliary, formal):
    # 暂存互相独立。两份内容全部核对后，仍按增量包、正式包的顺序公开。
    with ThreadPoolExecutor(max_workers=2) as pool:
        pair = pool.submit(stage, *auxiliary)
        main = pool.submit(stage, *formal)
        publish(pair.result(), main.result())


if __name__ == "__main__":
    root = Path("artifacts")
    version = os.environ["DESKTOP_VERSION"]
    stem = f"AAW-Desktop-{version}-windows-x64"
    main_tag = f"desktop-v{version}"
    if os.environ["GITHUB_REF_NAME"] != main_tag:
        raise RuntimeError("Tag does not match verified version")
    aux_tag = f"desktop-delta-v{version}"
    sums = root / "SHA256SUMS"
    public = [
        root / (stem + "-setup.exe"),
        root / "desktop-update.json",
        root / "RELEASE_NOTES.md",
    ]
    with sums.open("w", encoding="utf8") as out:
        for p in public:
            with p.open("rb") as src:
                print(
                    hashlib.file_digest(src, "sha256").hexdigest(),
                    p.name,
                    sep="  ",
                    file=out,
                )
    auxiliary = (
        aux_tag,
        [root / (stem + "-delta.exe"), root / "desktop-delta.json"],
        [
            "--target",
            os.environ["GITHUB_SHA"],
            "--prerelease",
            "--title",
            aux_tag,
            "--notes",
            "Desktop 自动更新专用。请使用正式版完整安装包。",
        ],
    )
    formal = (
        main_tag,
        public + [sums],
        [
            "--verify-tag",
            "--title",
            f"AAW Desktop {version}",
            "--notes-file",
            root / "RELEASE_NOTES.md",
        ],
    )
    stage_and_publish(auxiliary, formal)
