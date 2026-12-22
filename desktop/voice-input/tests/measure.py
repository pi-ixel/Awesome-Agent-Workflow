import json
import re
import statistics as st
from pathlib import Path


def norm(s):
    return re.sub("[^a-z0-9一-鿿]", "", s.lower())


def dist(a, b):
    d = list(range(len(a) + 1))
    for y in b:
        e = [d[0] + 1]
        for i, x in enumerate(a):
            e.append(min(e[-1] + 1, d[i + 1] + 1, d[i] + (x != y)))
        d = e
    return d[-1]


import array
import os
import subprocess
import sys
import time
import wave

import psutil

root = Path(sys.argv[2]).resolve()
import hashlib

manifest = root / "SHA256SUMS"
if manifest.exists():
    for row in manifest.read_text().splitlines():
        h, name = row.split("  ")
        assert hashlib.sha256((root / name).read_bytes()).hexdigest().upper() == h
exe = Path(sys.argv[1]).resolve()
os.chdir(root)
refs = Path("terms4/refs.txt").read_text(encoding="utf8").splitlines() + [
    Path("ref.txt").read_text(encoding="utf8")
]
keys = ["rust", "rust", "rust", "会话", "会话", "会话", "线程", "进程", "编译", "索引", "异步", "会话", "绘画", "现成", "下一步", "rest", "gitstatus", "gitdiff", "npmtest", "cargocheck"]
files = [f"terms4/test{i}.wav" for i in range(20)] + ["sample.wav"]
t = time.perf_counter
start = t()
p = subprocess.Popen(
    [exe, "--replay", *[root / f for f in files]],
    cwd=exe.parent if (exe.parent / "senseready").is_dir() else root,
    stdout=subprocess.PIPE,
    encoding="utf8",
)
proc = psutil.Process(p.pid)
assert p.stdout.readline().strip() == "ready"
print("cold", t() - start, flush=True)
begin = t()


def cpu():
    return sum(proc.cpu_times()[:2])


base = cpu()
rows = []
finals = []
for i, file in enumerate(files):
    start = t()
    first = None
    text = ""
    while True:
        line = p.stdout.readline().strip()
        if line == "done":
            break
        ev = json.loads(line)
        if ev["text"] and first is None:
            first = t() - start
        if ev["kind"] == "final":
            text += ev["text"]
            finaltime = t() - start
    a, b = norm(refs[i]), norm(text)
    rows.append((dist(a, b), len(a), i < 20 and keys[i] in b, first))
    print(file, text, rows[-1], flush=True)
    if i < 20:
        with wave.open(file) as w:
            samples = array.array("h", w.readframes(w.getnframes()))
        last = max(k for k, v in enumerate(samples) if abs(v) > 295)
        finals.append(finaltime - (last // 320 + 1) * 0.02)
    if i == 19:
        print(
            "CPU%",
            100 * (cpu() - base) / (t() - begin) / psutil.cpu_count(),
            "RSS",
            proc.memory_info().rss / 2**20,
            "peak",
            proc.memory_info().peak_wset / 2**20,
            flush=True,
        )
print("median final", st.median(finals))
assert p.wait() == 0
accuracy = 1 - sum(x[0] for x in rows[:20]) / sum(x[1] for x in rows[:20])
terms = sum(x[2] for x in rows[:12])
print(
    "accuracy",
    accuracy,
    "terms",
    terms,
    "/12",
    "all keys",
    sum(x[2] for x in rows),
    "/20",
    "first",
    st.median(x[3] for x in rows if x[3]),
)
assert accuracy >= 0.939 and terms / 12 >= 0.8667
