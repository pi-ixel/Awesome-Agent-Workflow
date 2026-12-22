import statistics
import subprocess
import sys
import time
from pathlib import Path

import psutil

exe = Path(sys.argv[1]).resolve()
data = []
for i in range(30):
    t = time.perf_counter()
    child = subprocess.Popen([exe, "--replay"], cwd=exe.parent, stdout=subprocess.PIPE)
    assert child.stdout.readline().strip() == b"ready"
    ready = time.perf_counter()
    assert child.wait(timeout=3) == 0
    end = time.perf_counter()
    assert not psutil.pid_exists(child.pid)
    data.append(
        (
            (ready - t) * 1000,
            (end - ready) * 1000,
            psutil.Process().memory_info().rss / 2**20,
        )
    )
print(len(data), data[0], data[-1])
for col in zip(*data):
    print(statistics.median(col), sorted(col)[28], max(col))
