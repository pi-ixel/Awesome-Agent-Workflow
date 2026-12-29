"""仅签发受限数据文件。资源包不接受目录遍历或外部程序。"""

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import tempfile

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey


def manifest(root, kind, version):
    if not re.fullmatch(r"[1-9][0-9]*\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", version):
        raise ValueError("需要正式语义版本")
    names = (
        ["dictionary.json"]
        if kind == "dictionary"
        else ["tinyasr/zh.tzf", "tinyasr/silero_vad.onnx"]
    )
    files = []
    for name in names:
        path = root / name
        size = path.stat().st_size
        if not 0 < size <= (536870912 if kind == "model" else 1048576):
            raise ValueError("资源大小不符合限制")
        if kind == "dictionary":
            rules = json.loads(path.read_bytes())
            seen = set()
            if not isinstance(rules, list) or not 1 <= len(rules) <= 2048:
                raise ValueError("词典条数不符合限制")
            for rule in rules:
                if (
                    not {"from", "to"}
                    <= set(rule)
                    <= {"from", "to", "context", "exclude"}
                ):
                    raise ValueError("仅支持文字规则")
                for value in rule.values():
                    if (
                        not value.strip()
                        or len(value.encode()) > 128
                        or not all(c.isalnum() or c in " .+-_" for c in value)
                    ):
                        raise ValueError("非法术语")
                token = rule["from"], rule.get("context")
                if token in seen:
                    raise ValueError("词典冲突")
                seen.add(token)
        with path.open("rb") as stream:
            digest = hashlib.file_digest(stream, "sha256").hexdigest()
        files.append(dict(name=name, size=size, sha256=digest))
    return dict(
        schema=1, engine="tinyasr-zh-1" if kind == "model" else "sensevoice-1", kind=kind, version=version, files=files
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("kind", choices=["model", "dictionary"])
    parser.add_argument("version")
    args = parser.parse_args()
    description = manifest(args.root, args.kind, args.version)
    key = Ed25519PrivateKey.from_private_bytes(
        base64.b64decode(os.environ["AAW_DESKTOP_SIGNING_KEY"], validate=True)
    )
    if key.public_key().public_bytes_raw() != base64.b64decode(
        os.environ["AAW_DESKTOP_UPDATE_PUBLIC_KEY"], validate=True
    ):
        raise ValueError("密钥不匹配")
    payload = json.dumps(description, separators=(",", ":")).encode()
    envelope = dict(
        payload=base64.b64encode(payload).decode(),
        signature=base64.b64encode(key.sign(payload)).decode(),
    )
    header = json.dumps([envelope], separators=(",", ":")).encode()
    with tempfile.TemporaryDirectory(dir=args.root) as staging:
        path = Path(staging) / (args.kind + ".aawresource")
        with path.open("wb") as output:
            output.write(b"AAWR1" + len(header).to_bytes(4, "little") + header)
            for entry in description["files"]:
                with (args.root / entry["name"]).open("rb") as stream:
                    shutil.copyfileobj(stream, output)
        path.replace(args.root / path.name)
    (args.root / (args.kind + ".json.sig")).write_text(
        json.dumps(envelope), encoding="utf8"
    )
