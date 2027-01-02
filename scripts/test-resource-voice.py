"""通过识别进程公开协议验证离线词典优先级和真实命令保护。"""

import subprocess, sys, tempfile, json, os
from pathlib import Path

with tempfile.TemporaryDirectory() as tmp:
    path = Path(tmp) / "dictionary.json"
    path.write_text(
        json.dumps([dict(context="请", from_="小蓝", to="AAW")]).replace(
            "from_", "from"
        )
    )
    inputs = [
        {"text": "请打开小蓝"},
        {"text": "请打开小蓝", "rules": [{"from": "小蓝", "to": "用户"}]},
        {"text": "请执行 git checkout 小蓝"},
    ]
    result = subprocess.run(
        [sys.argv[1]],
        input="".join(json.dumps(row) + "\n" for row in inputs),
        capture_output=True,
        encoding="utf8",
        env=dict(os.environ, AAW_DICTIONARY=str(path)),
        check=True,
    )
    assert [json.loads(row)["text"] for row in result.stdout.splitlines()] == [
        "请打开AAW",
        "请打开用户",
        inputs[2]["text"],
    ]

    data = Path(__file__).resolve().parents[1] / "services/voice-input" / "dist"
    exe = Path(sys.argv[1]).resolve()
    result = subprocess.run(
        [exe, "--probe", "model"], cwd=data, capture_output=True, check=True, timeout=15
    )
    assert json.loads(result.stdout) == {
        "model": True,
        "commands": True,
        "dictionary": True,
    }
