"""Reuse only an installer verifier built for the exact embedded resource manifest."""

import hashlib
import os
from pathlib import Path
import shutil
import subprocess


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def prepare_verifier(manifest, target, cache_dir):
    binary = target / "release" / "verify-resources.exe"
    # Actions keys cover source, toolchain, profile and build recipe. Independently
    # check the bytes generated from the actual packaged files before using a hit.
    if cache_dir:
        cache = Path(cache_dir)
        stored = cache / binary.name
        receipt = cache / "receipt.txt"
        expected = digest(manifest)
        if (stored.is_file() and receipt.is_file() and
                receipt.read_bytes() == f"{expected} {digest(stored)}".encode("ascii")):
            binary.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(stored, binary)
            print("Verified cached delta resource checker")
            return

    subprocess.run(
        ["cargo", "build", "--locked", "--release",
         "--manifest-path", Path(__file__).with_name("verify-resources") / "Cargo.toml",
         "--target-dir", target],
        env=dict(os.environ, AAW_DELTA_ASSETS=str(manifest)),
        check=True,
    )
    if cache_dir:
        cache.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(binary, stored)
        receipt.write_bytes(f"{expected} {digest(binary)}".encode("ascii"))
