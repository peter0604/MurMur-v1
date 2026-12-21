import threading

import numpy as np
import pytest
from starlette.testclient import TestClient

from murmur.jobs import Jobs
from murmur.library import Library
from murmur.server import create_app


class FakeEngine:
    """Says "Line 1." "Line 2." ... one per step, waiting at each step for the test to let it go on."""

    def __init__(self, steps=3):
        self.steps, self.go, self.reached, self.calls, self.error = steps, threading.Semaphore(0), threading.Semaphore(0), [], None

    def release(self):
        pass

    def transcribe(self, path, *, restore, speakers, terms, resume, progress, partial, check):
        self.calls.append({"path": path, "restore": restore, "speakers": speakers, "terms": terms, "resume": resume})
        if self.error:
            raise self.error
        lines = list(resume["segments"]) if resume else []
        for i in range(int(resume["at"]) // 10 if resume else 0, self.steps):
            self.reached.release()
            while not self.go.acquire(timeout=0.02):
                check()
            check()
            lines = [*lines, {"start": i * 10.0, "end": i * 10 + 9.0, "text": f"Line {i + 1}.", **({"speaker": 1} if speakers else {})}]
            partial(lines, (i + 1) * 10.0, (i + 1) / self.steps)
        check()
        return {"segments": lines, "duration": self.steps * 10.0, "voices": {1: np.eye(256)[0]} if speakers else {}, "note": ""}


@pytest.fixture
def engine():
    return FakeEngine()


@pytest.fixture
def library(tmp_path):
    return Library(tmp_path / "Murmur")


@pytest.fixture
def jobs(library, engine):
    j = Jobs(library, engine)
    j.start()
    yield j
    j.stop()


@pytest.fixture
def web(library, jobs):
    with TestClient(create_app(library, jobs), base_url="http://127.0.0.1", headers={"X-Murmur": "1"}) as c:
        yield c
