"""Replay actual PCM through the sidecar, testing both endpoint latency and pause safety."""
import json
import subprocess
import sys
import time
import wave
from array import array
from pathlib import Path
from tempfile import TemporaryDirectory

exe = Path(sys.argv[1]).resolve()
root = Path(__file__).resolve().parent / "fixtures/terms4"


def speech(i):
    with wave.open(str(root / f"test{i}.wav")) as f:
        x = array("h", f.readframes(f.getnframes()))
    active = [j for j, v in enumerate(x) if abs(v) > 295]
    return x[max(0, active[0] - 640):active[-1]+1]


def play(pcm):
    with TemporaryDirectory() as tmp:
        path = Path(tmp) / "utterance.wav"
        with wave.open(str(path), "wb") as f:
            f.setparams((1, 2, 16000, 0, "NONE", ""))
            f.writeframes(pcm.tobytes())
        with subprocess.Popen([exe, "--replay", path], cwd=exe.parent,
                              stdout=subprocess.PIPE, encoding="utf8") as p:
            assert p.stdout.readline().strip() == "ready"
            start = time.perf_counter()
            results = []
            for line in p.stdout:
                if line.strip() == "done":
                    break
                ev = json.loads(line)
                if ev["kind"] == "final":
                    results.append((ev["text"], time.perf_counter()-start))
            assert p.wait(timeout=5) == 0
            return results


a = speech(1)
b = speech(8)[640:]  # Remove pre-roll so only the inserted silence counts.
out = play(a + array("h", [0])*16000)
assert len(out) == 1 and "解析器" in out[0][0], out
delay = out[0][1] - len(a)/16000
print("final ms", round(delay*1000))
for ms in (160, 220, 240):
    out = play(a + array("h", [0]) * (16 * ms) + b)
    assert len(out) == 1 and "解析器" in out[0][0] and "编译" in out[0][0], out
    print("short pause preserved", ms)
assert 0.2 <= delay <= 0.500, delay
