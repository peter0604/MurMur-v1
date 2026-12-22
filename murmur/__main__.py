"""Start Murmur: the server in the background of this process, the page in the browser. Run again: just opens the page."""
import argparse
import fcntl
import http.client
import json
import logging
import logging.handlers
import signal
import socket
import subprocess
import sys
import threading
import time
import urllib.request
import webbrowser

import uvicorn

from . import __version__, paths
from .engine.pipeline import Engine
from .jobs import Jobs
from .library import Library
from .server import create_app

PORTS = range(47800, 47806)
IDLE = 12 * 3600  # seconds without an open page and with nothing to do before Murmur closes itself


def ask(port, path, post=False):
    """A Murmur already running on this port answers; anything else gives None."""
    request = urllib.request.Request(f"http://127.0.0.1:{port}{path}", method="POST" if post else "GET", headers={"X-Murmur": "1"})
    try:
        with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(request, timeout=2) as r:
            return json.load(r)
    except (OSError, ValueError, http.client.HTTPException):  # nothing there, or a program that is not a web page
        return None


def running():
    for port in PORTS:
        hello = ask(port, "/api/hello")
        if isinstance(hello, dict) and hello.get("app") == "murmur":
            return port, hello.get("version")
    return None, None


def free_port():
    """An open socket on the first free port. It stays open, so no other program can take the port before the server starts."""
    for port in PORTS:
        s = socket.socket()
        s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            s.bind(("127.0.0.1", port))
            s.listen()
            return s
        except OSError:
            s.close()
    trouble(f"Other programs are using all of its ports ({PORTS[0]}-{PORTS[-1]}). Restart your Mac and open Murmur again.")


def claim(folder, patience=60):
    """The right to work on this folder. Two Murmurs would overwrite each other's files, so there is only ever one.

    Waits while another one is closing. Returns None if another one is open (two quick clicks on the icon). The claim ends
    with this process, however it ends.
    """
    folder.mkdir(parents=True, exist_ok=True)
    f = open(folder / ".in-use", "a")
    end = time.monotonic() + patience
    while True:
        try:
            fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
            return f
        except BlockingIOError:
            if running()[0]:
                return None
            if time.monotonic() > end:
                trouble("Another Murmur is still closing. Wait a minute and open Murmur again.")
            time.sleep(0.3)


def trouble(text):
    """Say why Murmur does not open. The icon has no window for messages, so on a Mac it is a small alert."""
    if sys.platform == "darwin":
        script = 'on run a\ndisplay alert "Murmur could not open" message (item 1 of a)\nend run'
        subprocess.Popen(["osascript", "-e", script, text], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
    sys.exit("Murmur could not open. " + text)


def show(port):
    url = f"http://127.0.0.1:{port}/"
    if sys.platform == "darwin":
        subprocess.run(["open", url])
    else:
        webbrowser.open(url)


def check():
    """Transcribe a short sample. Any problem on this Mac shows up here, not in the middle of the first lecture."""
    if not Engine().try_out():
        sys.exit("The speech engine starts on this Mac but does not hear speech correctly.")
    print("  The speech engine works on this Mac.")


def main():
    options = argparse.ArgumentParser(prog="murmur")
    options.add_argument("--no-browser", action="store_true", help="start without opening the page")
    options.add_argument("--background", action="store_true", help="start and return at once (used by the Murmur icon)")
    options.add_argument("--check", action="store_true", help="only try the speech engine out (used by the installer)")
    args = options.parse_args()
    if args.check:
        return check()

    old = None
    for _ in range(60):
        port, version = running()
        if not port or version == __version__:
            break
        old = version  # an older one is still open: let it save and close
        ask(port, "/api/quit", post=True)
        time.sleep(0.5)
    else:
        trouble("An older Murmur is still open and does not close. Restart your Mac and open Murmur again.")
    if port:
        return None if args.no_browser else show(port)
    if old == "2.0.0":  # the only version without claim(): it may still be saving after its page is gone, for 20 seconds at most
        time.sleep(20)

    paths.support().mkdir(parents=True, exist_ok=True)
    if args.background:  # a process of its own, so the icon can be clicked again to open the page
        with open(paths.support() / "start.log", "w") as out:
            subprocess.Popen([sys.executable, "-m", "murmur"], stdin=subprocess.DEVNULL, stdout=out, stderr=out, start_new_session=True)
        return None
    to_file = logging.handlers.RotatingFileHandler(paths.support() / "murmur.log", maxBytes=1_000_000, backupCount=1, encoding="utf-8")
    logging.basicConfig(level=logging.INFO, handlers=[to_file], format="%(asctime)s %(levelname)s %(message)s")
    log = logging.getLogger("murmur")

    mine = claim(paths.library() / "Data")
    if not mine:
        port, _ = running()
        return show(port) if port and not args.no_browser else None
    door = free_port()
    port = door.getsockname()[1]
    library = Library(paths.library())
    jobs = Jobs(library, Engine())
    server = None

    def quit():
        server.should_exit = True

    app = create_app(library, jobs, quit)
    server = uvicorn.Server(uvicorn.Config(app, log_config=None, access_log=False, timeout_graceful_shutdown=3))

    def watch():
        while not server.started:
            time.sleep(0.05)
            if server.should_exit:
                return
        log.info("Murmur %s on port %s, files in %s", __version__, port, library.root)
        if not args.no_browser:
            show(port)
        while not server.should_exit:
            time.sleep(5)
            if not jobs.busy() and time.monotonic() - app.state.seen.last > IDLE:
                log.info("closing: no page open and nothing to do")
                quit()

    threading.Thread(target=watch, daemon=True).start()
    jobs.start()
    # The server closes tidily on this signal (logging out, shutting the Mac down) and then sends it again, which would end
    # this process before jobs.stop() has saved the transcript in progress.
    signal.signal(signal.SIGTERM, lambda *_: None)
    try:
        server.run(sockets=[door])
    finally:
        jobs.stop()
        log.info("closed")


if __name__ == "__main__":
    main()
