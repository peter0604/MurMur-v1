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


@pytest.fixture
def old(ports, monkeypatch, tmp_path):
    """Starts stand-ins for a Murmur that is already open: old(port, versions it reports, does it close when asked)."""
    servers = []

    def begin(port, *versions, closes=True):
        versions = list(versions)

        class Page(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                version = versions.pop(0) if len(versions) > 1 else versions[0]
                body = json.dumps({"app": "murmur", "version": version}).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def do_POST(self):
                self.do_GET()
                if closes:
                    threading.Thread(target=end, args=(server,)).start()

            def log_message(self, *a):
                pass

        server = http.server.ThreadingHTTPServer(("127.0.0.1", port), Page)
        servers.append(server)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        return server

    def end(server):
        if server in servers:
            servers.remove(server)
            server.shutdown()
            server.server_close()

    real, begin.slept, begin.claimed = time.sleep, [], []
    monkeypatch.setenv("MURMUR_HOME", str(tmp_path / "home"))
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setattr(start.time, "sleep", lambda s: (begin.slept.append(s), real(0.01)))
    monkeypatch.setattr(start, "claim", lambda folder: begin.claimed.append(folder))  # gives None: another one got it, so main() ends
    monkeypatch.setattr(sys, "argv", ["murmur", "--no-browser"])
    yield begin
    for server in list(servers):
        end(server)


def test_an_old_one_that_does_not_close_is_reported(ports, old):
    old(ports[0], "1.0", closes=False)
    with pytest.raises(SystemExit, match="still open"):
        start.main()
    assert not old.claimed


def test_all_old_ones_are_closed(ports, old):
    old(ports[0], "2.0.1-old")
    old(ports[1], "2.0.1-old")
    start.main()
    assert old.claimed and not answering(ports) and max(old.slept) < 1


def test_the_first_version_gets_time_to_save(ports, old):
    """2.0.0 does not know claim(), and its page is gone before it has finished saving."""
    old(ports[0], "2.0.0")
    start.main()
    assert old.claimed and max(old.slept) >= 20


def test_a_new_one_that_opens_meanwhile_is_not_taken_for_the_old_one(ports, old):
    old(ports[0], "1.0", start.__version__, closes=False)
    start.main()
    assert not old.claimed


def test_another_program_on_the_port_does_not_matter(ports, old):
    with socket.socket() as s:
        s.bind(("127.0.0.1", ports[0]))
        s.listen()

        def answer():
            while True:
                try:
                    c, _ = s.accept()
                except OSError:
                    return
                c.recv(1000)
                c.sendall(b"hello\r\n")
                c.close()

        threading.Thread(target=answer, daemon=True).start()
        start.main()
        assert old.claimed
        s.shutdown(socket.SHUT_RDWR)


def test_the_port_is_ours_from_the_moment_it_is_chosen(ports):
    first, second = start.free_port(), start.free_port()
    assert [s.getsockname()[1] for s in (first, second)] == [ports[0], ports[1]]
    with socket.socket() as other, pytest.raises(OSError):
        other.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        other.bind(("127.0.0.1", ports[0]))
        other.listen()
    first.close()
    second.close()
