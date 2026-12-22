import hashlib
import lzma
import struct
import sys
from pathlib import Path


def digest(data):
    return hashlib.sha256(data).hexdigest()


installers = list(Path(sys.argv[1]).glob("*setup.exe"))
if len(installers) != 1 or not installers[0].name.endswith("-windows-x64-setup.exe"):
    raise ValueError("Expected a single Windows installer")
resources = Path(__file__).resolve().parents[1] / "dist"
for path in installers:
    data = path.read_bytes()
    offset = data.index(b"\xef\xbe\xad\xdeNullsoftInst") + 24
    assert data[offset] == 0x5D
    filters = [
        {
            "id": lzma.FILTER_LZMA1,
            "dict_size": int.from_bytes(data[offset + 1 : offset + 5], "little"),
        }
    ]
    stream = lzma.LZMADecompressor(lzma.FORMAT_RAW, filters=filters).decompress(
        data[offset + 5 :]
    )
    hashes = set()
    i = 0
    while i < len(stream):
        n = struct.unpack_from("<I", stream, i)[0]
        assert i + 4 + n <= len(stream)
        block = stream[i + 4 : i + 4 + n]
        hashes.add(digest(block))
        if (
            block.startswith(b"MZ")
            and b"__TAURI_BUNDLE_TYPE_VAR_NSS__TAURI_BUNDLE_TYPE_VAR_NSS" in block
        ):
            hashes.add(
                digest(
                    block.replace(
                        b"__TAURI_BUNDLE_TYPE_VAR_NSS__TAURI_BUNDLE_TYPE_VAR_NSS",
                        b"__TAURI_BUNDLE_TYPE_VAR_NSS__TAURI_BUNDLE_TYPE_VAR_UNK",
                    )
                )
            )
        i += 4 + n
    for name in (
        "aaw-voice.exe", "onnxruntime.dll", "sherpa-onnx-c-api.dll",
        "senseready/model.int8.onnx", "senseready/tokens.txt", "LICENSE.pinyin",
    ):
        assert digest((resources / name).read_bytes()) in hashes, name
    assert "voice-input".encode("utf-16le") in stream[:100000]
    print(path.name, "verified staged speech resources")
