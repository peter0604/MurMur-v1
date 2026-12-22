"""Your recordings and transcripts, as ordinary files:

~/Murmur/Transcripts/<course>/<name>.txt   what you read (kept up to date by Murmur)
~/Murmur/Data/<id>/                        the recording, its lines and details (what Murmur works from)
"""
import json
import logging
import os
import re
import secrets
import shutil
import threading
import time
from pathlib import Path

from . import voicebook

log = logging.getLogger("murmur")

DEFAULTS = {
    "fileName": "", "duration": 0, "status": "queued", "stage": "", "folder": "", "settings": {}, "note": "", "speakerNames": {}, "autoNames": {},
    "voices": {}, "mergedFrom": None, "resumeFrac": 0, "audio": None, "audioSize": 0, "copy": None,
}  # fmt: skip
PRIVATE = {"voices", "copy", "audio", "old"}  # not sent to the page


class NotFound(KeyError):
    pass


def clock(seconds):
    s = int(max(0, seconds))
    return (f"{s // 3600}:{s // 60 % 60:02d}" if s >= 3600 else str(s // 60)) + f":{s % 60:02d}"


def safe_name(name):
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "_", name).strip(" .")[:120] or "transcript"


def _write(path, value):
    """All or nothing: a crash or a full disk never leaves half a file."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".new")
    try:
        with open(tmp, "w", encoding="utf-8") as f:
            f.write(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except OSError:
        tmp.unlink(missing_ok=True)
        raise


class Library:
    def __init__(self, root):
        self.root = Path(root)
        self.data, self.copies = self.root / "Data", self.root / "Transcripts"
        self.data.mkdir(parents=True, exist_ok=True)
        self.copies.mkdir(exist_ok=True)
        self.lock = threading.RLock()
        self.files, self.folders, self._text = {}, {}, {}
        try:
            self.folders = {f["id"]: f for f in json.loads((self.data / "folders.json").read_text("utf-8"))}
        except FileNotFoundError:
            pass
        except (ValueError, KeyError, TypeError):
            log.exception("folders.json is damaged; kept as folders-damaged.json")
            os.replace(self.data / "folders.json", self.data / "folders-damaged.json")
        for info in self.data.glob("*/info.json"):
            try:
                f = {**json.loads(json.dumps(DEFAULTS)), **json.loads(info.read_text("utf-8"))}
                if f["id"] == info.parent.name:
                    self.files[f["id"]] = f
            except (ValueError, KeyError, TypeError, OSError):
                log.exception("skipping a damaged entry: %s", info)

    # ---------- reading ----------
    def get(self, id):
        try:
            return self.files[id]
        except KeyError:
            raise NotFound(id) from None

    def public(self, f):
        return {**{k: v for k, v in f.items() if k not in PRIVATE}, "hasAudio": bool(f["audio"])}

    def state(self):
        with self.lock:
            files = sorted(self.files.values(), key=lambda f: -f["uploaded"])
            return {
                "files": [self.public(f) for f in files],
                "folders": [{"id": x["id"], "name": x["name"], "vocab": x.get("vocab", "")} for x in sorted(self.folders.values(), key=lambda x: x["name"].lower())],
            }

    def lines(self, id):
        return self.progress(id)[0]

    def _lines_file(self, f):
        """Transcribing again (f["old"]: what it had before) writes to a file of its own, so the old lines stay until the new ones are finished."""
        return self.data / f["id"] / ("again.json" if "old" in f and f["status"] != "done" else "lines.json")

    def progress(self, id):
        """The lines, and up to which second they reach if the recording is not finished (0: finished, or nothing yet)."""
        try:
            saved = json.loads(self._lines_file(self.get(id)).read_text("utf-8"))
        except FileNotFoundError:
            return [], 0
        return (saved["lines"], saved["at"]) if isinstance(saved, dict) else (saved, 0)

    def audio_path(self, id):
        f = self.get(id)
        path = self.data / id / f["audio"] if f["audio"] else None
        return path if path and path.exists() else None

    def search(self, words):
        q = words.lower().strip()
        with self.lock:
            for id in self.files:
                if id not in self._text:
                    try:
                        self._text[id] = " ".join(x["text"] for x in self.lines(id)).lower()
                    except (ValueError, KeyError, TypeError, OSError):  # this one is damaged; the others can still be found
                        log.exception("cannot search in %s", id)
                        self._text[id] = ""
            return [f["id"] for f in self.files.values() if q in f["name"].lower() or q in self._text[f["id"]]]

    # ---------- writing ----------
    def save(self, f, copy=False):
        with self.lock:
            if f["id"] not in self.files:
                return  # deleted meanwhile: writing would bring it back
            if copy and f["status"] in ("done", "error"):
                self._write_copy(f)
            _write(self.data / f["id"] / "info.json", {k: v for k, v in f.items() if k not in ("rev", "textRev", "frac", "held")})

    def touch(self, f, **changes):
        """A change worth showing but not worth writing to disk (progress)."""
        with self.lock:
            f.update(changes)

    def save_lines(self, f, lines, copy=False, at=0):
        """`at` is part of the same file as the lines, so after a crash the two always belong together."""
        with self.lock:
            if f["id"] not in self.files:
                return
            _write(self._lines_file(f), {"at": at, "lines": lines} if at else lines)
            if f["status"] == "done":
                f.pop("old", None)
            self._lines_changed(f)
            self.save(f, copy)

    def start_over(self, f, **new):
        """Transcribe again. One single write: it happens completely or, on a full disk, not at all."""
        with self.lock:
            (self.data / f["id"] / "again.json").unlink(missing_ok=True)  # from an earlier time
            f.update(new, old={k: f[k] for k in new})
            self._lines_changed(f)
            try:
                self.save(f)
            except OSError:
                self.put_back(f)
                raise

    def put_back(self, f):
        """It did not work: the old transcript counts again."""
        with self.lock:
            f.update(f.pop("old"))
            self._lines_changed(f)

    def _lines_changed(self, f):
        self._text.pop(f["id"], None)
        f["textRev"] = f.get("textRev", 0) + 1

    def new_id(self):
        return f"{int(time.time() * 1000):x}{secrets.token_hex(3)}"

    def add(self, id, name, **details):
        f = {**json.loads(json.dumps(DEFAULTS)), "id": id, "name": name.strip() or "Recording", "uploaded": int(time.time() * 1000), **details}
        with self.lock:
            if f["folder"] not in self.folders:
                f["folder"] = ""
            self.files[id] = f
            try:
                self.save(f)
            except OSError:
                del self.files[id]
                shutil.rmtree(self.data / id, ignore_errors=True)
                raise
        return f

    def delete(self, id):
        with self.lock:
            f = self.get(id)
            del self.files[id]
            self._text.pop(id, None)
            self._remove_copy(f)
            shutil.rmtree(self.data / id, ignore_errors=True)

    def rename(self, id, name):
        with self.lock:
            f = self.get(id)
            f["name"] = name.strip() or f["name"]
            self.save(f, copy=True)

    def move(self, id, folder):
        with self.lock:
            f = self.get(id)
            f["folder"] = folder if folder in self.folders else ""
            voicebook.recognise(f, self.folders.get(f["folder"]))
            self.save(f, copy=True)

    def edit(self, id, texts, before):
        """Your corrections: one text per line, in order. A line you emptied goes away. `before`: the texts you started from."""
        with self.lock:
            f, lines = self.get(id), self.lines(id)
            if f["status"] not in ("done", "error") or before != [x["text"] for x in lines] or len(texts) != len(lines):
                raise ValueError("The transcript changed meanwhile. Open it again and repeat the edit.")
            lines = [{**line, "text": " ".join(str(t).split())} for line, t in zip(lines, texts)]
            self.save_lines(f, [x for x in lines if x["text"]], copy=True)

    # ---------- folders ----------
    def _save_folders(self):
        _write(self.data / "folders.json", list(self.folders.values()))

    def add_folder(self, name):
        with self.lock:
            folder = {"id": self.new_id(), "name": name.strip() or "Folder", "vocab": "", "voices": []}
            self.folders[folder["id"]] = folder
            self._save_folders()
            return folder

    def set_terms(self, id, text):
        with self.lock:
            if id not in self.folders:
                raise NotFound(id)
            self.folders[id]["vocab"] = text
            self._save_folders()

    # ---------- speakers ----------
    def name_speaker(self, id, k, name):
        """Rename speaker k ("" brings back "Speaker k"). Returns what was learned: how many other lectures got the name."""
        with self.lock:
            f = self.get(id)
            folder = self.folders.get(f["folder"])
            f["speakerNames"].pop(k, None)
            f["autoNames"].pop(k, None)
            if name:
                f["speakerNames"][k] = name
            learned = voicebook.learn(f, k, name, folder)
            self.save(f, copy=True)
            others = self._spread(f, folder) if learned else 0
            return {"learned": learned and bool(name), "others": others, "inFolder": bool(folder)}

    def learn_names(self, f):
        """A finished recording: remember the voices you named while it was still being transcribed."""
        with self.lock:
            folder = self.folders.get(f["folder"])
            if any([voicebook.learn(f, k, name, folder) for k, name in f["speakerNames"].items() if k not in f["autoNames"]]):
                self._spread(f, folder)

    def _spread(self, f, folder):
        """The folder's voices changed: name them in its other lectures too. Returns in how many."""
        self._save_folders()
        named = [g for g in self.files.values() if g is not f and g["folder"] == f["folder"] and g["status"] == "done" and voicebook.recognise(g, folder)]
        for g in named:
            self.save(g, copy=True)
        return len(named)

    # ---------- joining the parts of one lecture ----------
    def merge(self, ids, name):
        with self.lock:
            parts = [self.get(i) for i in ids]
            if len(parts) < 2 or any(f["status"] != "done" or not self.lines(f["id"]) for f in parts):
                raise ValueError("Only finished transcripts can be merged.")
            at, lines, people = 0.0, [], []
            for f in parts:
                own = self.lines(f["id"])
                number = voicebook.join(people, f, own)
                for x in own:
                    line = {**x, "start": round(x["start"] + at, 2), "end": round(x["end"] + at, 2)}
                    lines.append({**line, "speaker": number[x["speaker"]]} if x.get("speaker") else line)
                at += max(f["duration"], own[-1]["end"])
            f = self.add(
                self.new_id(), name or parts[0]["name"] + " (full)", duration=at, status="done", folder=parts[0]["folder"], settings=parts[0]["settings"],
                speakerNames={str(n): p["name"] for n, p in enumerate(people, 1) if p["name"]},
                voices={str(n): p["print"] for n, p in enumerate(people, 1) if p["print"]}, mergedFrom=[p["name"] for p in parts],
            )  # fmt: skip
            try:
                self.save_lines(f, lines, copy=True)
            except OSError:
                self.delete(f["id"])
                raise
            return f

    # ---------- the readable copy ----------
    def as_text(self, f):
        """Same sections as on the page (groups() in web/formats.js)."""
        out, name, n, end = [], None, 0, 0
        for x in self.lines(f["id"]):
            k, pause = x.get("speaker"), x["start"] - end
            who = f["speakerNames"].get(str(k)) or f"Speaker {k}" if k else ""
            if not out or who != name or (n > 6 and pause > 2.5) or (n > 11 and pause > 0.6) or n > 24:
                out.append(f"[{clock(x['start'])}] " + (who + "\n" if who else ""))
                name, n = who, 0
            out[-1] += (" " if n else "") + x["text"]
            n, end = n + 1, x["end"]
        return f["name"] + "\n\n" + "\n\n".join(out) + "\n"

    def _remove_copy(self, f):
        if f["copy"]:
            old = self.copies / f["copy"]
            old.unlink(missing_ok=True)
            if old.parent != self.copies and old.parent.exists() and not any(old.parent.iterdir()):
                old.parent.rmdir()
            f["copy"] = None

    def _write_copy(self, f):
        folder = self.folders.get(f["folder"])
        place = Path(safe_name(folder["name"])) if folder else Path()
        base = safe_name(f["name"])
        taken = {g["copy"] for g in self.files.values() if g is not f}
        n, name = 1, place / f"{base}.txt"
        while str(name) in taken or (str(name) != f["copy"] and (self.copies / name).exists()):  # never write over a file that is not ours
            n += 1
            name = place / f"{base} ({n}).txt"
        if not self.lines(f["id"]):
            return self._remove_copy(f)
        _write(self.copies / name, self.as_text(f))
        if str(name) != f["copy"]:  # only now: on a full disk the old copy stays
            self._remove_copy(f)
        f["copy"] = str(name)
