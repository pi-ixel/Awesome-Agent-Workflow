import json
import math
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
report = Path(sys.argv[sys.argv.index("--report") + 1]).resolve() if "--report" in sys.argv else None
os.chdir(root)
suite = next((name for name in ("independent", "commands", "holdout") if "--" + name in sys.argv), None)
if suite:
    lines = Path(__file__).with_name(suite + ".txt").read_text(encoding="utf8").splitlines()
    refs, keys = zip(*(line.split("|") for line in lines))
    keys = list(map(norm, keys))
    files = [f"{i}.wav" for i in range(len(refs))]
    term_count = len(keys)
else:
    refs = Path("terms4/refs.txt").read_text(encoding="utf8").splitlines() + [
        Path("ref.txt").read_text(encoding="utf8")
    ]
    keys = ["rust", "rust", "rust", "会话", "会话", "会话", "线程", "进程", "编译", "索引", "异步", "会话", "绘画", "现成", "下一步", "rest", "gitstatus", "gitdiff", "npmtest", "cargocheck"]
    files = [f"terms4/test{i}.wav" for i in range(20)] + ["sample.wav"]
    term_count = 12
count = len(keys)
t = time.perf_counter
start = t()
p = subprocess.Popen(
    [exe, "--replay", *[root / f for f in files]],
    cwd=exe.parent,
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
transcripts = []
previews = []
finals = []
for i, file in enumerate(files):
    start = t()
    first = None
    text = ""
    preview = ""
    finaltime = None
    while True:
        line = p.stdout.readline().strip()
        assert line, "识别进程未给出结束事件"
        if line == "done":
            break
        ev = json.loads(line)
        if ev["text"] and first is None:
            first = t() - start
        if ev["kind"] == "preview":
            preview = ev["text"]
        if ev["kind"] == "final":
            text += ev["text"]
            finaltime = t() - start
    transcripts.append(text)
    previews.append(preview)
    a, b = norm(refs[i]), norm(text)
    rows.append((dist(a, b), len(a), i < count and keys[i] in b, first))
    print(file, text, rows[-1], flush=True)
    if i < count:
        with wave.open(file) as w:
            samples = array.array("h", w.readframes(w.getnframes()))
        last = max(k for k, v in enumerate(samples) if abs(v) > 295)
        finals.append(finaltime - (last // 320 + 1) * 0.02 if finaltime is not None else float("inf"))
    if i == count - 1:
        cpu_percent = 100 * (cpu() - base) / (t() - begin) / psutil.cpu_count()
        print(
            "CPU%",
            cpu_percent,
            "RSS",
            proc.memory_info().rss / 2**20,
            "peak",
            proc.memory_info().peak_wset / 2**20,
            flush=True,
        )
print("median final", st.median(finals))
print("last preview edits", sum(dist(norm(a), norm(b)) for a, b in zip(refs[:count], previews[:count])),
      "empty previews", previews[:count].count(""))
assert p.wait() == 0
if report:
    report.write_text(json.dumps({
        "previews": dict(zip(files, previews, strict=True)),
        "texts": dict(zip(files, transcripts, strict=True)),
        "ms": round(st.median(finals) * 1000, 1),
        "cpu_percent": cpu_percent,
        "delays": [round(delay * 1000, 1) for delay in finals],
    }, ensure_ascii=False), encoding="utf8")
accuracy = 1 - sum(x[0] for x in rows[:count]) / sum(x[1] for x in rows[:count])
terms = sum(x[2] for x in rows[:term_count])
first_times = sorted(x[3] if x[3] is not None else float("inf") for x in rows[:count])
print(
    "accuracy",
    accuracy,
    "terms",
    terms,
    f"/{term_count}",
    "all keys",
    sum(x[2] for x in rows),
    f"/{count}",
    "first",
    st.median(first_times),
)
command_ids = [i for i, key in enumerate(keys) if key.startswith(("git", "npm", "cargo"))]
if command_ids:
    hits = sum(rows[i][2] for i in command_ids)
    spaced = sum(
        re.search(r"(?<![a-z0-9])" + re.escape(refs[i].split(" ", 1)[1].rstrip("。").lower()) + r"(?![a-z0-9])",
                  transcripts[i].lower()) is not None
        for i in command_ids
    )
    print("commands", hits, "with spaces", spaced, "/", len(command_ids))
p95 = math.ceil(count * .95) - 1
print("final p95", sorted(finals)[p95], "worst", max(finals), "first p95", first_times[p95],
      "first worst", max(first_times), "empty", first_times.count(float("inf")))
if suite == "holdout" and "--accept" not in sys.argv:
    print("holdout (report only), meets accuracy and keyword thresholds:", accuracy >= 0.939 and terms / term_count >= 0.8667)
else:
    assert accuracy >= 0.939 and terms / term_count >= 0.8667
if "--accept" in sys.argv:
    assert st.median(finals) <= 0.500, "定稿中位数超过 500 毫秒"
    assert st.median(first_times) <= 0.800, "首字中位数超过 800 毫秒"
if "--fast" in sys.argv:
    assert 0.200 <= st.median(finals) <= 0.300, "定稿中位数应在 200–300 毫秒"
