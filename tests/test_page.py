"""The page in a real browser (tests/page.js), with a stand-in for the speech engine. Needs Node with Playwright."""
import os
import shutil
import subprocess
import threading
import time
from pathlib import Path

import numpy as np
import pytest
import uvicorn

from murmur.engine.audio import AudioError
from murmur.jobs import Jobs
from murmur.server import create_app
from test_audio import make, tone

HERE = Path(__file__).parent
SAID = [
    "Sovereignty is the main point today.", "This will be on the exam.", "The treaty was signed in 1648.", "A question from the back?",
    "Yes, exactly.", "See you <b>next</b> week & bye.",
]  # fmt: skip


class Slow:
    def release(self):
        pass

    def transcribe(self, path, *, restore, speakers, terms, resume, progress, partial, check):
        if path.stat().st_size < 10:
            raise AudioError("This is not a recording.")
        lines = list(resume["segments"]) if resume else []
        progress("Preparing audio", 0.5)
        for i in range(len(lines), len(SAID)):
            for _ in range(5):
                time.sleep(0.03)
                check()
            lines = [*lines, {"start": i * 2.0, "end": i * 2 + 1.8, "text": SAID[i], **({"speaker": 2 if i == 3 else 1} if speakers else {})}]
            partial(lines, i * 2 + 2.0, (i + 1) / len(SAID))
        return {"segments": lines, "duration": 12.0, "voices": {1: np.eye(256)[0], 2: np.eye(256)[1]} if speakers else {}, "note": ""}


def node_with_playwright():
    if not shutil.which("node"):
        return False
    return subprocess.run(["node", "-e", "require('playwright')"], capture_output=True, cwd=HERE).returncode == 0


@pytest.mark.skipif(not node_with_playwright(), reason="needs Node with Playwright")
def test_page(library, tmp_path):
    jobs = Jobs(library, Slow())
    jobs.start()
    server = None
    app = create_app(library, jobs, lambda: setattr(server, "should_exit", True))
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=0, log_level="warning"))
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.02)
    port = server.servers[0].sockets[0].getsockname()[1]
    make(tmp_path / "Week 1 part 1.wav", tone(12, rate=16000), rate=16000)
    shutil.copy(tmp_path / "Week 1 part 1.wav", tmp_path / "Week 1 part 2.wav")
    shutil.copy(tmp_path / "Week 1 part 1.wav", tmp_path / "<img src=x onerror=alert(1)>.wav")
    (tmp_path / "broken.wav").write_bytes(b"x")
    env = {**os.environ, "SHOTS": os.environ.get("SHOTS", "")}
    r = subprocess.run(["node", HERE / "page.js", f"http://127.0.0.1:{port}/", tmp_path, library.root], capture_output=True, text=True, timeout=100, env=env)
    print(r.stdout, r.stderr)
    server.should_exit = True
    thread.join(5)
    jobs.stop()
    assert r.returncode == 0, r.stdout + r.stderr


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node")
def test_exam_hints():
    root = HERE.parent
    r = subprocess.run(["node", root / "test" / "hints.test.js", root / "murmur" / "web" / "hints.js"], capture_output=True, text=True)
    assert r.returncode == 0, r.stdout + r.stderr


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node")
@pytest.mark.parametrize("speakers", [False, True])
def test_text_copy_has_the_same_sections_as_the_page(library, tmp_path, speakers):
    import json

    r, t, lines = np.random.default_rng(5), 0.0, []
    for i in range(200):
        lines.append({"start": round(t, 2), "end": round(t + 2, 2), "text": f"Line {i}.", **({"speaker": 1 + int(r.integers(0, 40) == 0)} if speakers else {})})
        t += 2 + float(r.choice([0, 0.3, 0.7, 3]))
    f = library.add("abc", "Lecture", status="done", speakerNames={"2": "Dana"})
    library.save_lines(f, lines, copy=True)
    (tmp_path / "f.json").write_text(json.dumps({**f, "segments": lines}))
    (tmp_path / "t.mjs").write_text(
        f"import {{ EXP }} from {json.dumps((HERE.parent / 'murmur/web/formats.js').as_uri())};\n"
        "import fs from 'fs'; process.stdout.write(EXP.txt(JSON.parse(fs.readFileSync(process.argv[2])), true));"
    )
    (tmp_path / "package.json").write_text('{"type":"module"}')
    out = subprocess.run(["node", tmp_path / "t.mjs", tmp_path / "f.json"], capture_output=True, text=True)
    assert out.stdout == (library.copies / "Lecture.txt").read_text(encoding="utf-8"), out.stderr
    assert out.stdout.count("\n\n[") > 8
