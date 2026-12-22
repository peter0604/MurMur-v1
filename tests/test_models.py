"""Downloading the models, from a small local server that misbehaves on purpose."""
import hashlib
import http.server
import threading

import numpy as np
import pytest

from murmur.engine import models

DATA = np.random.default_rng(0).integers(0, 256, 3_000_000, np.uint8).tobytes()


@pytest.fixture
def site(monkeypatch):
    class Site(http.server.BaseHTTPRequestHandler):
        asked, trouble = [], []  # trouble: "cut", "cut in pieces", "damaged" or "error", one per request

        def do_GET(self):
            start = int((self.headers.get("Range") or "bytes=0-")[6:-1])
            self.asked.append(start)
            trouble = self.trouble.pop(0) if self.trouble else ""
            if trouble == "error":
                return self.send_error(503)
            if trouble == "cut in pieces":  # sent without saying how long it is, then the connection drops
                self.send_response(206 if start else 200)
                self.send_header("Transfer-Encoding", "chunked")
                self.end_headers()
                return self.wfile.write(b"200000\r\n" + DATA[start : start + 1_000_000])
            body = b"?" * (len(DATA) - start) if trouble == "damaged" else DATA[start:]
            self.send_response(206 if start else 200)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body[: len(body) // 2] if trouble == "cut" else body)

        def log_message(self, *a):
            pass

    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(models, "SITE", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setattr(models, "FILES", [(models.VOICE, "onnx/model.onnx", "model.onnx", len(DATA), hashlib.sha256(DATA).hexdigest())])
    monkeypatch.setattr(models, "TOTAL", len(DATA))
    monkeypatch.setattr(models.time, "sleep", lambda s: None)
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    yield Site
    server.shutdown()


def arrived(root):
    return (root / models.VOICE / "model.onnx").read_bytes() == DATA and models.missing(root) == []


def test_plain_download_reports_progress(site, tmp_path):
    seen = []
    models.download(tmp_path, seen.append)
    assert arrived(tmp_path) and seen == sorted(seen) and seen[-1] == 1


def test_goes_on_after_the_connection_drops(site, tmp_path):
    site.trouble[:] = ["cut", "error"]
    models.download(tmp_path)
    assert arrived(tmp_path) and site.asked == [0, 1_500_000, 1_500_000]


def test_goes_on_after_a_drop_in_a_download_of_unknown_length(site, tmp_path):
    site.trouble[:] = ["cut in pieces"] * 2
    models.download(tmp_path)
    assert arrived(tmp_path)


def test_a_damaged_file_is_fetched_again(site, tmp_path):
    site.trouble[:] = ["damaged"]
    models.download(tmp_path)
    assert arrived(tmp_path)


def test_no_internet_is_said_in_plain_words(site, tmp_path):
    site.trouble[:] = ["error"] * 20
    with pytest.raises(models.DownloadError, match="Check your internet"):
        models.download(tmp_path)
    assert models.missing(tmp_path)
