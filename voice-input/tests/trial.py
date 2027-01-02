"""Compare uncorrected file-mode transcripts with the approved trial page."""
import json
import subprocess
import sys
from pathlib import Path

exe = Path(sys.argv[1]).resolve()
fixtures = Path(__file__).parent.resolve() / "fixtures" / "terms4"
expected = json.loads(Path(__file__).with_name("trial.json").read_text(encoding="utf8"))
files = [fixtures / f"test{i}.wav" for i in range(len(expected))]
actual = subprocess.check_output([exe, "--transcribe", *files], cwd=exe.parent,
                                 stdin=subprocess.DEVNULL, encoding="utf8", timeout=120)
assert actual.splitlines() == expected, actual
print("trial page parity:", len(expected))
