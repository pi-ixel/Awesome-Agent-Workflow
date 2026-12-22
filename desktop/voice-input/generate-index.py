"""Regenerate the offline index with pypinyin==0.56.0 (see LICENSE.pinyin).
Edit the word and space-separated context fields in zh.tsv, then run this script.
Normal builds do not require Python or pypinyin.
"""
from pathlib import Path
from pypinyin import lazy_pinyin

root = Path(__file__).resolve().parent
source = root / "zh.tsv"
rows = [line.split("\t") for line in source.read_text(encoding="utf8").splitlines()]
syllables = sorted({s for word, _, _ in rows for s in lazy_pinyin(word)})
assert len(syllables) < 256
codes = {s: i for i, s in enumerate(syllables, 1)}
index = bytearray(0x9FA6 - 0x4E00)
for offset in range(len(index)):
    sounds = lazy_pinyin(chr(0x4E00 + offset), errors="ignore")
    if len(sounds) == 1:
        index[offset] = codes.get(sounds[0], 0)
for row in rows:
    row[1] = ",".join(str(codes[s]) for s in lazy_pinyin(row[0]))
(root / "han.bin").write_bytes(index)
source.write_bytes("\n".join("\t".join(row) for row in rows).encode("utf8"))
