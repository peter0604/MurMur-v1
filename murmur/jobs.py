"""The queue: one recording at a time, in the background, with pause and resume."""
import logging
import os
import subprocess
import sys
import threading
import time

from . import voicebook
from .engine.audio import AudioError
from .engine.models import DownloadError

log = logging.getLogger("murmur")
FORGET_AFTER = 120  # seconds without work before the speech model leaves the memory (about 1 GB)
SAVE_EVERY = 15  # seconds between saves of a transcript in progress


class Cancelled(Exception):
    pass


class Jobs:
    def __init__(self, library, engine):
        self.library, self.engine = library, engine
        self.change = threading.Condition(library.lock)
        self.queue, self.current, self.stopping = [], None, False
        self.live = {}  # id -> lines so far, for the recording being transcribed
        self._caffeine = None
        for f in sorted(library.files.values(), key=lambda f: f["uploaded"]):
            if f["status"] in ("queued", "working"):  # closed half way: go on where it stopped
                f["status"], f["stage"] = "queued", ""
                self.queue.append(f["id"])
        self.thread = threading.Thread(target=self._run, name="transcriber", daemon=True)

    def start(self):
        self.thread.start()

    def stop(self):
        """Save where we are and end (the app is closing)."""
        with self.change:
            self.stopping = True
            self.change.notify_all()
        if self.thread.is_alive():
            self.thread.join(timeout=20)

    def busy(self):
        with self.change:
            return bool(self.current or self.queue) and not self._held()

    def _held(self):
        """A paused recording holds up the ones after it."""
        return any(f["status"] == "paused" for f in self.library.files.values())

    def lines(self, id):
        with self.change:
            return self.live[id] if id in self.live else self.library.lines(id)

    # ---------- buttons ----------
    def add(self, id):
        with self.change:
            self.queue.append(id)
            self.change.notify_all()

    def pause(self, id):
        with self.change:
            f = self.library.get(id)
            if f["status"] in ("working", "queued"):
                self.library.touch(f, status="paused", stage="", held=self.current != id)
                self.library.save(f)
            elif f["status"] != "paused":  # the page was a moment behind
                raise ValueError("This recording is already finished, so there is nothing to pause.")

    def resume(self, id):
        with self.change:
            f = self.library.get(id)
            if f["status"] != "paused":
                return
            self.library.touch(f, status="working" if self.current == id else "queued", held=False)
            if self.current != id:
                self.queue = [id] + [i for i in self.queue if i != id]
            self.change.notify_all()
            self.library.save(f)

    def again(self, id):
        with self.change:
            f = self.library.get(id)
            if not self.library.audio_path(id):
                raise ValueError("The recording itself is not kept for this file.")
            if f["status"] not in ("done", "error"):
                raise ValueError("This file is already being transcribed.")
            terms = self.library.folders.get(f["folder"], {}).get("vocab")  # the course's list may have grown since the first time
            settings = {**f["settings"], "vocab": terms} if terms else f["settings"]
            self.library.start_over(f, status="queued", stage="", note="", resumeFrac=0, speakerNames={}, autoNames={}, voices={}, settings=settings)
            self.queue.append(id)
            self.change.notify_all()

    def delete(self, id):
        with self.change:
            self.queue = [i for i in self.queue if i != id]
            self.library.delete(id)
            self.change.notify_all()

    # ---------- the worker ----------
    def _run(self):
        while True:
            with self.change:
                while not self.stopping and (not self.queue or self._held()):
                    self._keep_awake(False)
                    if not self.change.wait(timeout=FORGET_AFTER):
                        self.engine.release()
                if self.stopping:
                    return self._keep_awake(False)
                id = self.queue.pop(0)
                f = self.library.files.get(id)
                if f is None:
                    continue
                self.current = id
                self.library.touch(f, status="working", stage="Starting", frac=0)
            self._keep_awake(True)
            try:
                self._work(f)
            except Cancelled:
                pass
            except (AudioError, DownloadError) as e:
                self._fail(f, str(e))
            except MemoryError:
                self._fail(f, "This Mac ran out of memory. Close some other apps and try again.")
            except OSError as e:
                log.exception("transcribing %s", id)
                self._fail(f, "The disk is full. Free some space and try again." if e.errno == 28 else f"Something went wrong with the files ({e}).")
            except Exception as e:  # one bad recording must not stop the queue
                log.exception("transcribing %s", id)
                self._fail(f, f"Something went wrong ({type(e).__name__}: {e}).")
            finally:
                with self.change:
                    self.current = None
                    self.live.pop(id, None)

    def _fail(self, f, message):
        with self.change:
            if f["id"] in self.library.files:
                retry = "old" in f
                if retry:
                    self.live.pop(f["id"], None)
                    self.library.put_back(f)
                if retry and f["status"] == "done":
                    f["note"] = f"Transcribing again did not work, so this is still the earlier transcript. {message}"
                else:
                    f.update(status="error", stage=message)
                try:
                    self.library.save(f)
                except OSError:
                    log.exception("could not save the error")

    def _work(self, f):
        id, lib = f["id"], self.library
        path = lib.audio_path(id)
        if not path:
            raise AudioError("The recording is missing from the Murmur folder.")
        lines, reached = lib.progress(id)
        if not (lines and reached):
            lines, reached = [], 0
        resume = {"at": reached, "segments": lines} if lines else None
        saved = float("-inf")
        began = [None, 0.0]  # when transcribing itself began and from what share, for the time left

        def check():
            with self.change:
                while id in lib.files and f["status"] == "paused" and not self.stopping:
                    if not f.get("held"):
                        lib.touch(f, held=True)
                        lib.save_lines(f, lines, at=reached)
                        self._keep_awake(False)
                    self.change.wait()
                if self.stopping and id in lib.files:
                    lib.save_lines(f, lines, at=reached)
                if self.stopping or id not in lib.files:
                    raise Cancelled
                self._keep_awake(True)

        def show(stage, frac):
            with self.change:
                if id in lib.files:
                    now = {"frac": frac, "stage": f"{stage} {frac:.0%}" if frac else stage}
                    lib.touch(f, **(now if f["status"] == "working" else {}))

        def partial(new, at, frac):
            nonlocal lines, reached, saved
            with self.change:
                if id not in lib.files:
                    return
                lines, reached = new, at
                self.live[id] = new
                f["textRev"] = f.get("textRev", 0) + 1
                f["resumeFrac"] = frac
                if began[0] is None:
                    began[:] = time.monotonic(), frac
                left = (time.monotonic() - began[0]) / (frac - began[1]) * (1 - frac) if frac > began[1] else 0
                show("Transcribing", frac)
                if left > 20 and f["status"] == "working":
                    f["stage"] += f" · ~{left:.0f} s left" if left < 90 else f" · ~{left / 60:.0f} min left"
                if time.monotonic() - saved > SAVE_EVERY:
                    saved = time.monotonic()
                    lib.save_lines(f, lines, at=reached)

        s = f["settings"]
        speakers = s.get("speakers") or None
        result = self.engine.transcribe(
            path, restore=bool(s.get("restore")), speakers=speakers, terms=s.get("vocab", ""), resume=resume, progress=show, partial=partial, check=check
        )
        with self.change:
            check()  # inside the lock, so a pause or delete comes either before this or after the recording is done
            f.update(
                status="done", stage="", resumeFrac=0, duration=result["duration"], note=result["note"],
                voices={str(k): voicebook.encode(v) for k, v in result["voices"].items()},
            )  # fmt: skip
            f.pop("held", None)
            voicebook.recognise(f, lib.folders.get(f["folder"]))
            lib.save_lines(f, result["segments"], copy=True)
            lib.learn_names(f)

    def _keep_awake(self, on):
        """The Mac should not fall asleep in the middle of a lecture."""
        if on and not self._caffeine and sys.platform == "darwin":
            try:
                self._caffeine = subprocess.Popen(["caffeinate", "-i", "-w", str(os.getpid())])
            except OSError:
                pass
        if not on and self._caffeine:
            self._caffeine.terminate()
            self._caffeine.wait()
            self._caffeine = None
