"""Fingerprint the release binary, independently of the PPTX verifier run on it."""
import hashlib
import re
import subprocess


def build_key(tree):
    digest = hashlib.sha256()
    names = set()
    for entry in tree.rstrip(b"\0").split(b"\0"):
        meta, name = entry.split(b"\t", 1)
        # Only regular, top-level test drivers. Keep all subtrees including src and vendor.
        if meta.startswith(b"100") and re.fullmatch(rb"verify-[\w-]+\.cjs", name):
            continue
        names.add(name)
        digest.update(entry + b"\0")
    if not {b"src", b"Cargo.lock", b"Cargo.toml", b"vendor"} <= names:
        raise ValueError("Missing presentation build inputs")
    return digest.hexdigest()


if __name__ == "__main__":
    print(build_key(subprocess.check_output(
        ["git", "ls-tree", "--full-tree", "-z", "HEAD:desktop/prototypes/presentation"]
    )))
