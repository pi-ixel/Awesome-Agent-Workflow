"""Exercise the release signer on hosted runners. Discard all test signatures."""
import base64
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

version = os.environ["DESKTOP_VERSION"]
key = Ed25519PrivateKey.generate()
public = key.public_key()
with tempfile.TemporaryDirectory(dir=".") as temp:
    root = Path(temp)
    for file in Path("artifacts").iterdir():
        os.link(file, root / file.name)
    subprocess.run(
        [
            sys.executable, "desktop/scripts/sign-update.py",
            "--directory", temp, "--version", version,
            "--notes-file", f"desktop/release-notes/{version}.md",
        ],
        env=dict(
            os.environ,
            AAW_DESKTOP_SIGNING_KEY=base64.b64encode(key.private_bytes_raw()).decode(),
            AAW_DESKTOP_UPDATE_PUBLIC_KEY=base64.b64encode(public.public_bytes_raw()).decode(),
        ),
        check=True,
    )
    for name in ("desktop-update.json", "desktop-delta.json"):
        signed = json.loads((root / name).read_bytes())
        payload = base64.b64decode(signed["payload"], validate=True)
        public.verify(base64.b64decode(signed["signature"], validate=True), payload)
        if json.loads(payload)["version"] != version:
            raise ValueError(name)
        print("Verified temporary signature", name)
