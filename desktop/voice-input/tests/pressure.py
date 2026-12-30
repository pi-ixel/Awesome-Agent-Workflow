"""Run two real-time replays under the same bounded CPU load and compare final text."""
import argparse
import json
from pathlib import Path
import statistics
import subprocess
import sys
import tempfile
import time

import psutil


def run(exe, workers, output, suite):
    load = []
    try:
        for _ in range(workers):
            load.append(subprocess.Popen([sys.executable, "-c", """
import time
end = time.monotonic() + 130
while time.monotonic() < end:
    sum(range(5000))
"""]))
        time.sleep(1)
        print(exe, "workers", workers, "starting CPU %", psutil.cpu_percent(interval=1), flush=True)
        tests = Path(__file__).resolve().parent
        files = [tests / "fixtures"] if suite == "terms4" else [tests.parent / "target" / suite, "--" + suite]
        subprocess.run([sys.executable, "-X", "utf8", tests / "measure.py", exe,
                        *files, "--report", output], check=True, timeout=125)
        return json.loads(output.read_text(encoding="utf8"))
    finally:
        for child in load:
            child.terminate()
            child.wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("baseline", type=Path)
    parser.add_argument("candidate", type=Path)
    parser.add_argument("--workers", type=int, default=min(8, psutil.cpu_count() // 2))
    parser.add_argument("--suite", choices=["terms4", "commands", "independent", "holdout"], default="terms4")
    parser.add_argument("--targets", action="store_true", help="require <=300 ms median and <=2%% CPU")
    args = parser.parse_args()
    if not 0 <= args.workers < psutil.cpu_count():
        parser.error("leave at least one logical processor free")
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory) / "result.json"
        old = run(args.baseline, args.workers, path, args.suite)
        new = run(args.candidate, args.workers, path, args.suite)
    for file, text in old["texts"].items():
        assert new["texts"][file] == text, (file, text, new["texts"][file])
    print("identical transcripts", len(old["texts"]), "median ms", old["ms"], "->", new["ms"])
    if args.suite in ("terms4", "commands"):
        ids = range(16, 20) if args.suite == "terms4" else range(8)
        print("command median ms", *(statistics.median(r["delays"][i] for i in ids) for r in (old, new)))
    print("CPU %", old["cpu_percent"], "->", new["cpu_percent"])
    if args.targets:
        assert new["ms"] <= 300 and new["cpu_percent"] <= 2, "latency or CPU target missed"
    assert new["ms"] < old["ms"], "no median improvement"
