"""Preserve Cargo freshness only for byte-identical vendored inputs on fresh CI checkouts."""
import hashlib
import json
import os
from pathlib import Path


def prepare(root):
    vendor = root / "vendor"
    receipt = root / "target/ci-wry.json"
    files = {p.relative_to(vendor).as_posix(): p for p in vendor.rglob("*") if p.is_file()}
    if not files or any(p.is_symlink() for p in files.values()):
        raise ValueError("Expected regular vendored sources")
    hashes = {key: hashlib.sha256(p.read_bytes()).hexdigest() for key, p in files.items()}
    if receipt.exists():
        saved = json.loads(receipt.read_text(encoding="utf8"))
        if saved["sha256"] != hashes or set(saved["mtime"]) != set(files):
            raise ValueError("Cached Wry source mismatch")
        for key, p in files.items():
            os.utime(p, ns=(p.stat().st_atime_ns, saved["mtime"][key]))
        print("Verified Wry inputs", len(files))
    else:
        receipt.parent.mkdir(parents=True, exist_ok=True)
        receipt.write_text(json.dumps({
            "sha256": hashes,
            "mtime": {key: p.stat().st_mtime_ns for key, p in files.items()},
        }), encoding="utf8")


if __name__ == "__main__":
    if os.environ.get("GITHUB_ACTIONS") != "true":
        raise SystemExit("Only run on disposable GitHub runners")
    prepare(Path(__file__).resolve().parents[1] / "src-tauri")
