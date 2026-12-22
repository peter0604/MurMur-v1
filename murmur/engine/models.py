"""The model files: which ones, where from, and a download that can be interrupted.

Run `python -m murmur.engine.models` to fetch them all (the installer does).
"""
import hashlib
import http.client
import os
import ssl
import sys
import time
import urllib.request
from pathlib import Path

import certifi

from .. import paths

PARAKEET, SEGMENTATION, VOICE = "parakeet-tdt-0.6b-v2", "segmentation", "voice"
SITE = "https://huggingface.co"
_REPO = {
    PARAKEET: ("istupakov/parakeet-tdt-0.6b-v2-onnx", "5493f90c6c3e427f793f61f4529a9d4038c54ca6"),
    SEGMENTATION: ("onnx-community/pyannote-segmentation-3.0", "733a93b6473d019a773298e08cefa686894b1854"),
    VOICE: ("onnx-community/wespeaker-voxceleb-resnet34-LM", "6a61a1833ff2583aabeba044f5c8221f00b67ceb"),
}
# (folder, file there, file here, bytes, sha256)
FILES = [
    (PARAKEET, "config.json", "config.json", 221, "eaab520009b972fb278a2ecdadb80661031aac7d14cda8b23b6a89eefe1ddd1c"),
    (PARAKEET, "vocab.txt", "vocab.txt", 9384, "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d"),
    (PARAKEET, "nemo128.onnx", "nemo128.onnx", 138778, "52a876971ab68a567d3654ae5790234601146ca2808381204e00fdc5b99a3c07"),
    (PARAKEET, "decoder_joint-model.int8.onnx", "decoder_joint-model.int8.onnx", 9716793, "6f7419a468f5d001f29d80ff0fbaf11974232e92de5de69e98ac3b1598a527f4"),
    (PARAKEET, "encoder-model.int8.onnx", "encoder-model.int8.onnx", 636386400, "cae99be49f7c3534ca5325aa268a824cea7892041683d52e2827d6797b1da93f"),
    (SEGMENTATION, "onnx/model.onnx", "model.onnx", 5986908, "057ee564753071c0b09b5b611648b50ac188d50846bff5f01e9f7bbf1591ea25"),
    (VOICE, "onnx/model.onnx", "model.onnx", 26535549, "3955447b0499dc9e0a4541a895df08b03c69098eba4e56c02b5603e9f7f4fcbb"),
]
TOTAL = sum(f[3] for f in FILES)
TRIES = 6


class DownloadError(Exception):
    pass


def _here(folder, name, root):
    return Path(root) / folder / name


def missing(root=None):
    root = root or paths.models()
    return [f for f in FILES if not (p := _here(f[0], f[2], root)).exists() or p.stat().st_size != f[3]]


def _fetch(url, part, size, on_bytes, check):
    """Download into `part`, going on from what is already there."""
    have = part.stat().st_size if part.exists() else 0
    if have >= size:
        return
    request = urllib.request.Request(url, headers={"Range": f"bytes={have}-", "User-Agent": "murmur"} if have else {"User-Agent": "murmur"})
    context = ssl.create_default_context(cafile=os.environ.get("SSL_CERT_FILE") or certifi.where())
    with urllib.request.urlopen(request, timeout=30, context=context) as r, open(part, "ab" if r.status == 206 else "wb") as out:
        while block := r.read(1 << 20):
            if check:
                check()
            out.write(block)
            on_bytes(out.tell())
    if part.stat().st_size < size:  # a dropped connection ends quietly; the next try goes on from here
        raise OSError("the connection was interrupted")


def download(root=None, on_progress=None, check=None):
    """Fetch whatever is missing. on_progress(0..1). Safe to interrupt and run again."""
    root = Path(root or paths.models())
    todo = missing(root)
    before = TOTAL - sum(f[3] for f in todo)
    for folder, there, name, size, sha in todo:
        target = _here(folder, name, root)
        target.parent.mkdir(parents=True, exist_ok=True)
        part = target.with_name(target.name + ".part")
        repo, version = _REPO[folder]

        def report(n):
            if on_progress:
                on_progress(min(1.0, (before + n) / TOTAL))

        for attempt in range(TRIES):
            try:
                _fetch(f"{SITE}/{repo}/resolve/{version}/{there}", part, size, report, check)
                with open(part, "rb") as f:
                    if hashlib.file_digest(f, "sha256").hexdigest() == sha:
                        break
                part.unlink()  # damaged on the way: start this file over
                error = "the file arrived damaged"
            except (OSError, http.client.HTTPException) as e:  # no connection, dropped half way, nonsense from a hotel or campus Wi-Fi
                error = getattr(e, "reason", None) or e
                if getattr(e, "errno", None) == 28:
                    raise DownloadError("There is not enough free space on this Mac for the speech model (about 700 MB).") from e
            if attempt == TRIES - 1:
                raise DownloadError(f"Could not download the speech model ({error}). Check your internet and try again.")
            for _ in range(2 * (attempt + 1)):
                if check:
                    check()
                time.sleep(1)
        os.replace(part, target)
        before += size
        report(0)


if __name__ == "__main__":
    shown = -1

    def show(f):
        global shown
        if int(f * 100) != shown:
            shown = int(f * 100)
            print(f"\r  Downloading the speech model: {shown}% of {TOTAL // 1_000_000} MB ", end="", flush=True)

    try:
        download(on_progress=show)
        print("\r  The speech model is ready." + " " * 30)
    except DownloadError as e:
        sys.exit(f"\n{e}")
