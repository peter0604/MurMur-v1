"""Opening Murmur: never two at once on the same files, and trouble is said in plain words."""
import http.server
import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time

import pytest

import murmur.__main__ as start


@pytest.fixture
def ports(monkeypatch):
    """Free ports, so a Murmur that is really open on this computer is left alone."""
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        first = s.getsockname()[1]
    monkeypatch.setattr(start, "PORTS", range(first, first + 3))
    return start.PORTS


def launch(tmp_path, ports):
    code = f"import sys, murmur.__main__ as m; m.PORTS = range({ports[0]}, {ports[-1] + 1}); sys.argv = ['murmur', '--no-browser']; m.main()"
    env = {**os.environ, "MURMUR_HOME": str(tmp_path / "home"), "HOME": str(tmp_path)}
    return subprocess.Popen([sys.executable, "-c", code], env=env, stderr=subprocess.PIPE, text=True)


def answering(ports):
    return [p for p in ports if start.ask(p, "/api/hello")]


def until(test, seconds=20):
    end = time.monotonic() + seconds
    while not test():
        assert time.monotonic() < end, "did not happen in time"
        time.sleep(0.05)


def test_two_quick_clicks_open_one_murmur(tmp_path, ports):
    both = [launch(tmp_path, ports) for _ in range(2)]
    try:
        until(lambda: any(p.poll() is not None for p in both) or len(answering(ports)) > 1)
        assert sorted(str(p.poll()) for p in both) == ["0", "None"] and len(answering(ports)) == 1
    finally:
        for p in both:
            p.kill()


def test_a_new_one_waits_until_the_old_one_has_saved(tmp_path, ports):
    """Closing: the page is gone already, but the last lines are still being written."""
    old = start.claim(tmp_path / "home" / "Data")
    p = launch(tmp_path, ports)
    try:
        time.sleep(2)
        assert p.poll() is None and not answering(ports)
        old.close()
        until(lambda: answering(ports))
    finally:
        p.send_signal(signal.SIGTERM)
        assert p.wait(10) == 0


class Old(http.server.BaseHTTPRequestHandler):
    """An older Murmur that does not close."""

    def do_GET(self):
        body = json.dumps({"app": "murmur", "version": "1.0"}).encode()
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_POST = do_GET

    def log_message(self, *a):
        pass


def test_an_old_one_that_does_not_close_is_reported(tmp_path, ports, monkeypatch):
    server = http.server.ThreadingHTTPServer(("127.0.0.1", ports[0]), Old)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("MURMUR_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(start.time, "sleep", lambda s: None)
    monkeypatch.setattr(start, "create_app", lambda *a: pytest.fail("a second Murmur was started"))
    monkeypatch.setattr(sys, "argv", ["murmur", "--no-browser"])
    try:
        with pytest.raises(SystemExit, match="still open"):
            start.main()
    finally:
        server.shutdown()
        server.server_close()


def test_the_port_is_ours_from_the_moment_it_is_chosen(ports):
    first, second = start.free_port(), start.free_port()
    assert [s.getsockname()[1] for s in (first, second)] == [ports[0], ports[1]]
    with socket.socket() as other, pytest.raises(OSError):
        other.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        other.bind(("127.0.0.1", ports[0]))
        other.listen()
    first.close()
    second.close()
