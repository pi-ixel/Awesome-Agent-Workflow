import hashlib
import lzma
import struct
import sys
import zipfile
from pathlib import Path


def digest(data):
    return hashlib.sha256(data).hexdigest()


for path in Path(sys.argv[1]).glob("*setup.exe"):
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
    with zipfile.ZipFile(
        path.with_name(path.name.replace("setup.exe", "portable.zip"))
    ) as archive:
        files = {
            name.replace("\\", "/"): digest(archive.read(name))
            for name in archive.namelist()
            if not name.endswith("/")
        }
        missing = [k for k, v in files.items() if v not in hashes]
        print(
            path.name,
            len(files),
            sum(i.file_size for i in archive.infolist()),
            missing[:10],
            flush=True,
        )
        assert not missing
        voice = {k for k in files if k.startswith("voice-input/")}
        assert voice == (
            {
                "voice-input/" + k
                for k in [
                    "aaw-voice.exe",
                    "onnxruntime.dll",
                    "sherpa-onnx-c-api.dll",
                    "senseready/model.int8.onnx",
                    "senseready/tokens.txt",
                ]
            }
            if "full-offline" in path.name
            else set()
        )
        assert ("voice-input".encode("utf-16le") in stream[:100000]) == bool(voice)
