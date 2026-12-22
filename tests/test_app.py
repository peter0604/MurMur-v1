"""The queue, the files on disk and the web server together, with a stand-in for the speech engine."""
import json
import os
import subprocess
import sys
import threading
import time

import numpy as np
import pytest

from murmur import voicebook
from murmur.engine.audio import AudioError
from murmur.jobs import Jobs
from murmur.library import Library, _write

from conftest import FakeEngine


LINES = ["Line 1.", "Line 2.", "Line 3."]


def until(test, seconds=5):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if r := test():
            return r
        time.sleep(0.01)
    raise AssertionError("did not happen in time")


def send(web, name="Lecture 1.m4a", sound=b"sound", **q):
    settings = q.pop("settings", {})
    r = web.post("/api/files", params={"name": name, "settings": json.dumps(settings), **q}, content=sound)
    assert r.status_code == 201, r.text
    return r.json()["id"]


def status(web, id):
    return next(f for f in web.get("/api/state").json()["files"] if f["id"] == id)


def finished(web, engine, id, steps=3):
    for _ in range(steps):
        engine.go.release()
    return until(lambda: (f := status(web, id))["status"] == "done" and f)


def test_upload_transcribe_read(web, engine, library):
    folder = web.post("/api/folders", json={"name": "Intro to IR"}).json()["id"]
    id = send(web, folder=folder, settings={"vocab": "Morgenthau", "speakers": "auto", "restore": True})
    f = finished(web, engine, id)
    assert (f["name"], f["duration"], f["folder"], f["hasAudio"]) == ("Lecture 1", 30, folder, True)
    assert engine.calls[0] | {"path": 0} == {"path": 0, "restore": True, "speakers": "auto", "terms": "Morgenthau", "resume": None}
    assert [x["text"] for x in web.get(f"/api/files/{id}").json()["segments"]] == ["Line 1.", "Line 2.", "Line 3."]
    assert (library.copies / "Intro to IR" / "Lecture 1.txt").read_text() == "Lecture 1\n\n[0:00] Speaker 1\nLine 1. Line 2. Line 3.\n"


def test_text_shows_up_while_it_is_transcribed(web, engine):
    id = send(web)
    engine.go.release()
    until(lambda: len(web.get(f"/api/files/{id}").json()["segments"]) == 1)
    assert "33%" in status(web, id)["stage"]
    finished(web, engine, id, 2)


def test_audio_can_be_played_from_the_middle(web, engine):
    id = send(web, sound=b"0123456789")
    r = web.get(f"/api/files/{id}/audio", headers={"Range": "bytes=4-6"})
    assert (r.status_code, r.content, r.headers["content-type"]) == (206, b"456", "audio/mp4")


def test_pause_holds_the_queue_and_resume_goes_on(web, engine):
    a, b = send(web, "a.mp3"), send(web, "b.mp3")
    engine.go.release()
    until(lambda: status(web, a)["resumeFrac"] > 0)
    web.post(f"/api/files/{a}/pause")
    until(lambda: status(web, a).get("held"))
    for _ in range(6):
        engine.go.release()
    time.sleep(0.1)
    assert status(web, a)["status"] == "paused" and status(web, b)["status"] == "queued"
    web.post(f"/api/files/{a}/resume")
    until(lambda: status(web, a)["status"] == status(web, b)["status"] == "done")
    assert len(engine.calls) == 2  # it carried on, it did not start again


def test_pausing_a_recording_that_has_just_finished_is_refused(web, engine):
    """The page can be a second behind. It must not say "nothing else transcribes" while the next one runs."""
    a, b = send(web, "a.mp3"), send(web, "b.mp3")
    finished(web, engine, a)
    r = web.post(f"/api/files/{a}/pause")
    assert r.status_code == 409 and "already finished" in r.json()["error"]
    finished(web, engine, b)


def test_a_pause_at_the_very_last_moment_is_kept_or_refused(library):
    """Never accepted and then forgotten."""
    engine, answers = FakeEngine(), []
    jobs = Jobs(library, engine)
    real, work = jobs.change, engine.transcribe

    class Gap:
        """Presses Pause as soon as the lock is free after the engine has finished."""

        armed = False

        def __getattr__(self, name):
            return getattr(real, name)

        def __enter__(self):
            return real.__enter__()

        def __exit__(self, *e):
            real.__exit__(*e)
            if self.armed and threading.current_thread() is jobs.thread:
                self.armed = False
                t = threading.Thread(target=press)
                t.start()
                t.join(0.3)

    def press():
        try:
            jobs.pause("a")
            answers.append("paused")
        except ValueError:
            answers.append("refused")

    def transcribe(*args, **kw):
        result = work(*args, **kw)
        jobs.change.armed = True
        return result

    jobs.change, engine.transcribe = Gap(), transcribe
    f = library.add("a", "a", audio="audio.mp3")
    (library.data / "a" / "audio.mp3").write_bytes(b"x")
    jobs.add("a")
    for _ in range(3):
        engine.go.release()
    jobs.start()
    until(lambda: answers and f["status"] in ("done", "paused"))
    time.sleep(0.05)
    assert (answers, f["status"]) in ((["paused"], "paused"), (["refused"], "done"))
    jobs.stop()


def test_deleting_a_recording_while_it_is_transcribed(web, engine, library):
    a, b = send(web, "a.mp3"), send(web, "b.mp3")
    engine.go.release()
    until(lambda: status(web, a)["resumeFrac"] > 0)
    assert web.delete(f"/api/files/{a}").status_code == 200
    until(lambda: status(web, b)["status"] == "working")
    finished(web, engine, b)
    assert not (library.data / a).exists()
    assert web.get(f"/api/files/{a}").status_code == 404


def test_closing_and_opening_again_goes_on_where_it_stopped(web, engine, jobs, library):
    id = send(web)
    engine.go.release()
    until(lambda: status(web, id)["resumeFrac"] > 0)
    jobs.stop()
    again = Library(library.root)
    assert again.files[id]["status"] == "working"
    second = Jobs(again, engine)
    second.start()
    engine.go.release()
    engine.go.release()
    until(lambda: again.files[id]["status"] == "done")
    second.stop()
    assert engine.calls[-1]["resume"]["at"] == 10
    assert [x["text"] for x in again.lines(id)] == ["Line 1.", "Line 2.", "Line 3."]


@pytest.mark.parametrize("change", ["rename", "move", "name a speaker", "transcribe again", "nothing"])
def test_a_crash_never_leaves_a_hole_or_doubled_text(web, engine, library, monkeypatch, change):
    """The power goes at any moment: what is on disk then must go on to the same transcript."""
    monkeypatch.setattr("murmur.jobs.SAVE_EVERY", 0 if change in ("nothing", "transcribe again") else 1000)
    folder = web.post("/api/folders", json={"name": "IR"}).json()["id"]
    snapshots, write = [], _write

    def snapshot(path, value):
        write(path, value)
        snapshots.append({p.relative_to(library.root): p.read_bytes() for p in library.root.rglob("*") if p.is_file()})

    id = send(web, settings={"speakers": "auto"})
    if change == "transcribe again":
        finished(web, engine, id)
        assert web.patch(f"/api/files/{id}", json={"texts": ["Old 1.", "Old 2.", "Old 3."], "before": LINES}).status_code == 200
    monkeypatch.setattr("murmur.library._write", snapshot)
    if change == "transcribe again":
        assert web.post(f"/api/files/{id}/again").status_code == 200
        assert web.get("/api/search", params={"q": "old 1"}).json()["ids"] == []
    for n in (1, 2):
        engine.go.release()
        until(lambda n=n: len(web.get(f"/api/files/{id}").json()["segments"]) == n)
        if change == "rename":
            web.patch(f"/api/files/{id}", json={"name": f"New {n}"})
        elif change == "move":
            web.patch(f"/api/files/{id}", json={"folder": folder})
        elif change == "name a speaker":
            web.post(f"/api/files/{id}/speakers/1", json={"name": "Dana"})
    assert len(snapshots) >= 2
    monkeypatch.setattr("murmur.library._write", write)
    for i, files in enumerate(snapshots):
        root = library.root.parent / f"after crash {i}"
        for name, content in files.items():
            (root / name).parent.mkdir(parents=True, exist_ok=True)
            (root / name).write_bytes(content)
        after, quick = Library(root), FakeEngine()
        for _ in range(3):
            quick.go.release()
        jobs = Jobs(after, quick)
        jobs.start()
        until(lambda a=after: a.files[id]["status"] == "done")
        jobs.stop()
        assert [x["text"] for x in after.lines(id)] == LINES
    finished(web, engine, id, 1)


@pytest.mark.parametrize("error, says", [(AudioError("There is no sound in this file."), "no sound"), (RuntimeError("boom"), "boom"), (OSError(28, "full"), "disk is full")])
def test_a_bad_recording_is_reported_and_the_next_one_still_runs(web, engine, error, says):
    engine.error = error
    a = send(web, "bad.mp3")
    f = until(lambda: (f := status(web, a))["status"] == "error" and f)
    assert says in f["stage"]
    engine.error = None
    finished(web, engine, send(web, "good.mp3"))
    web.post(f"/api/files/{a}/again")
    finished(web, engine, a)


def test_edit_rename_move_and_search(web, engine, library):
    id = send(web, "Week 1.m4a")
    finished(web, engine, id)
    assert web.patch(f"/api/files/{id}", json={"texts": ["Kant  said so.", "", "Line 3."], "before": LINES}).status_code == 200
    assert web.get("/api/search", params={"q": "KANT"}).json()["ids"] == [id]
    assert web.get("/api/search", params={"q": "line 2"}).json()["ids"] == []
    folder = web.post("/api/folders", json={"name": "A/B: intro"}).json()["id"]
    web.patch(f"/api/files/{id}", json={"name": "Week 1: Kant?", "folder": folder})
    copies = [str(p.relative_to(library.copies)) for p in library.copies.rglob("*.txt")]
    assert copies == ["A_B_ intro/Week 1_ Kant_.txt"]
    assert "Kant said so. Line 3." in (library.copies / copies[0]).read_text()
    assert web.patch(f"/api/files/{id}", json={"texts": ["one"], "before": LINES}).status_code == 409  # stale page
    web.delete(f"/api/files/{id}")
    assert list(library.copies.rglob("*")) == []


def test_a_deleted_recording_never_comes_back(web, engine, library):
    id = send(web, "a.mp3")
    finished(web, engine, id)
    f = library.files[id]
    web.delete(f"/api/files/{id}")
    library.save(f, copy=True)  # something that was still busy with it
    assert not (library.data / id).exists() and not list(library.copies.rglob("*.txt"))
    assert web.patch(f"/api/files/{id}", json={"name": "b"}).status_code == 404


def test_one_damaged_transcript_does_not_break_the_search(web, engine, library):
    a, b = send(web, "a.mp3"), send(web, "b.mp3")
    finished(web, engine, a)
    finished(web, engine, b)
    (library.data / a / "lines.json").write_text("[{half")
    assert Library(library.root).search("line 2") == [b]


def test_same_name_twice_and_a_file_of_your_own_are_never_overwritten(web, engine, library):
    (library.copies / "Notes.txt").write_text("mine")
    a, b = send(web, "Notes.mp3"), send(web, "Notes.mp3")
    finished(web, engine, a)
    finished(web, engine, b)
    assert (library.copies / "Notes.txt").read_text() == "mine"
    assert sorted(p.name for p in library.copies.iterdir()) == ["Notes (2).txt", "Notes (3).txt", "Notes.txt"]


def test_a_lecturer_named_once_is_recognised_in_the_next_lecture(web, engine):
    folder = web.post("/api/folders", json={"name": "IR"}).json()["id"]
    a, b = (send(web, n, folder=folder, settings={"speakers": "auto"}) for n in ("1.mp3", "2.mp3"))
    finished(web, engine, a)
    finished(web, engine, b)
    r = web.post(f"/api/files/{a}/speakers/1", json={"name": "Dr. Cohen"}).json()
    assert r == {"learned": True, "others": 1, "inFolder": True}
    c = send(web, "3.mp3", folder=folder, settings={"speakers": 2})
    f = finished(web, engine, c)
    assert (f["speakerNames"], f["autoNames"]) == ({"1": "Dr. Cohen"}, {"1": 1})
    web.post(f"/api/files/{c}/speakers/1", json={"name": ""})
    assert status(web, c)["speakerNames"] == {}


def test_a_name_given_while_transcribing_is_remembered_too(web, engine):
    folder = web.post("/api/folders", json={"name": "IR"}).json()["id"]
    a = send(web, "1.mp3", folder=folder, settings={"speakers": "auto"})
    engine.go.release()
    until(lambda: web.get(f"/api/files/{a}").json()["segments"])
    web.post(f"/api/files/{a}/speakers/1", json={"name": "Dr. Cohen"})
    finished(web, engine, a, 2)
    f = finished(web, engine, send(web, "2.mp3", folder=folder, settings={"speakers": "auto"}))
    assert f["speakerNames"] == {"1": "Dr. Cohen"}


def test_different_voices_are_not_mixed_up():
    r = np.random.default_rng(0)
    a, b = r.normal(size=(2, 256))
    folder = {}
    voicebook.learn({"id": "x", "voices": {"1": voicebook.encode(a)}}, "1", "Dr. Cohen", folder)
    other = {"voices": {"1": voicebook.encode(b), "2": voicebook.encode(a + r.normal(size=256) * 0.4)}, "speakerNames": {}, "autoNames": {}}
    assert voicebook.recognise(other, folder)
    assert other["speakerNames"] == {"2": "Dr. Cohen"}


def test_merge_continues_the_times_and_keeps_the_lecturer_as_one_person(web, engine, library):
    a, b = send(web, "Lecture part 1.mp3"), send(web, "Lecture part 2.mp3")
    finished(web, engine, a)
    finished(web, engine, b)
    line = lambda t, k, text: {"start": t, "end": t + 1.0, "speaker": k, "text": text}  # noqa: E731
    library.save_lines(library.files[a], [line(0, 1, "long words of the lecturer"), line(2, 2, "question")])
    library.save_lines(library.files[b], [line(0, 1, "question"), line(2, 2, "long words of the lecturer")])
    library.name_speaker(b, "2", "Dr. Cohen")
    m = web.post("/api/merge", json={"ids": [a, b], "name": "Lecture"}).json()
    assert [(x["start"], x["speaker"]) for x in web.get(f"/api/files/{m['id']}").json()["segments"]] == [(0, 1), (2, 2), (30, 3), (32, 1)]
    assert (m["speakerNames"], m["duration"], m["hasAudio"], len(library.files)) == ({"1": "Dr. Cohen"}, 60, False, 3)


def test_merge_never_puts_words_under_another_name(library):
    """Part 2 is mostly a student's presentation."""
    cohen, dana = np.eye(256)[0], np.eye(256)[1]
    line = lambda t, k, text: {"start": t, "end": t + 1.0, "speaker": k, "text": text}  # noqa: E731

    def merged(names1, names2, voices=True, lecturer=1, student=2):
        p1 = library.add("p1", "Part 1", status="done", duration=10, speakerNames=names1, voices={"1": voicebook.encode(cohen)} if voices else {})
        p2 = library.add("p2", "Part 2", status="done", duration=10, speakerNames=names2,
                         voices={str(lecturer): voicebook.encode(cohen), str(student): voicebook.encode(dana)} if voices else {})  # fmt: skip
        library.save_lines(p1, [line(0, 1, "long words of the lecturer")])
        library.save_lines(p2, [line(0, student, "long long words of the student"), line(2, lecturer, "thank you")])
        f = library.merge(["p1", "p2"], "")
        return [f["speakerNames"].get(str(x["speaker"]), x["speaker"]) for x in library.lines(f["id"])]

    assert merged({"1": "Dr. Cohen"}, {"1": "Dr. Cohen", "2": "Dana"}) == ["Dr. Cohen", "Dana", "Dr. Cohen"]
    assert merged({"1": "Dr. Cohen"}, {"1": "Dr. Cohen", "2": "Dana"}, voices=False) == ["Dr. Cohen", "Dana", "Dr. Cohen"]
    assert merged({"1": "Dr. Cohen"}, {"2": "Dana"}, voices=False) == ["Dr. Cohen", "Dana", 3]
    assert merged({"1": "Dr. Cohen"}, {"1": "dr. cohen"}, voices=False) == ["Dr. Cohen", 2, "Dr. Cohen"]
    assert merged({"1": "Dr. Cohen"}, {}) == ["Dr. Cohen", 2, "Dr. Cohen"]  # nobody named in part 2: told apart by voice
    assert merged({}, {}) == [1, 2, 1]


def test_an_edit_from_an_old_tab_does_not_wipe_a_newer_one(web, engine):
    id = send(web)
    finished(web, engine, id)
    assert web.patch(f"/api/files/{id}", json={"texts": ["Newer.", *LINES[1:]], "before": LINES}).status_code == 200
    assert web.patch(f"/api/files/{id}", json={"texts": [*LINES[:2], "Older."], "before": LINES}).status_code == 409
    assert [x["text"] for x in web.get(f"/api/files/{id}").json()["segments"]] == ["Newer.", *LINES[1:]]


def test_other_websites_are_kept_out(web):
    assert web.get("/api/state", headers={"Host": "evil.example"}).status_code == 403
    assert web.get("/", headers={"Host": "evil.example:47800"}).status_code == 403
    del web.headers["X-Murmur"]
    assert web.get("/api/state").status_code == 403
    assert web.post("/api/quit").status_code == 403


def test_uploads_that_go_wrong_leave_nothing_behind(web, library, monkeypatch):
    assert web.post("/api/files", params={"name": "x.mp3"}, content=b"").status_code == 400
    assert web.post("/api/files", params={"name": "x.mp3", "settings": "nonsense"}, content=b"x").status_code == 400
    monkeypatch.setattr("murmur.server.ROOM", 1 << 60)
    assert web.post("/api/files", params={"name": "x.mp3"}, content=b"x").status_code == 507
    assert library.files == {} and [p for p in library.data.iterdir() if p.is_dir()] == []


def test_a_file_name_cannot_point_outside_the_library(web, engine, library):
    id = send(web, "../../../etc/passwd.mp3")
    assert status(web, id)["name"] == "passwd"
    assert library.audio_path(id).parent == library.data / id


def test_damaged_files_do_not_stop_murmur_from_opening(web, engine, library):
    good = send(web, "good.mp3")
    finished(web, engine, good)
    (library.data / "broken").mkdir()
    (library.data / "broken" / "info.json").write_text("{half")
    (library.data / "folders.json").write_text("[")
    again = Library(library.root)
    assert list(again.files) == [good] and again.folders == {}
    assert (library.data / "folders-damaged.json").exists()


def test_a_full_disk_never_damages_what_was_saved(web, engine, library, monkeypatch):
    id = send(web, "a.mp3")
    finished(web, engine, id)
    before = (library.data / id / "lines.json").read_text()

    def full(*a):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr("murmur.library.os.fsync", full)
    r = web.patch(f"/api/files/{id}", json={"texts": ["a", "b", "c"], "before": LINES})
    assert r.status_code == 507 and "disk is full" in r.json()["error"]
    assert (library.data / id / "lines.json").read_text() == before
    assert web.patch(f"/api/files/{id}", json={"name": "b"}).status_code == 507 and (library.copies / "a.txt").exists()
    assert not list(library.data.rglob("*.new"))


def test_after_a_full_disk_everything_can_be_tried_again(web, engine, library, jobs, monkeypatch):
    a, b = send(web, "a.mp3"), send(web, "b.mp3")
    finished(web, engine, a)
    finished(web, engine, b)
    real = os.fsync

    def full(*args):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr("murmur.library.os.fsync", full)
    assert web.post(f"/api/files/{a}/again").status_code == 507
    assert status(web, a)["status"] == "done" and web.get(f"/api/files/{a}").json()["segments"]
    assert web.post("/api/files", params={"name": "c.mp3"}, content=b"x").status_code == 507
    assert web.post("/api/merge", json={"ids": [a, b]}).status_code == 507
    assert set(library.files) == {a, b} == {p.name for p in library.data.iterdir() if p.is_dir()}
    monkeypatch.setattr("murmur.library.os.fsync", real)
    assert web.post(f"/api/files/{a}/again").status_code == 200
    engine.go.release()
    until(lambda: status(web, a)["resumeFrac"] > 0)
    web.post(f"/api/files/{a}/pause")
    until(lambda: status(web, a).get("held"))
    monkeypatch.setattr("murmur.library.os.fsync", full)
    web.post(f"/api/files/{a}/resume")
    monkeypatch.setattr("murmur.library.os.fsync", real)
    finished(web, engine, a, 2)


@pytest.mark.parametrize("write", [1, 2, 3])
def test_a_retry_that_is_not_saved_keeps_the_old_transcript(web, engine, library, monkeypatch, write):
    """The disk may fill up at any of the writes, and what counts is what the next start of Murmur finds."""
    a = send(web, "a.mp3", settings={"speakers": "auto"})
    finished(web, engine, a)
    assert web.post(f"/api/files/{a}/speakers/1", json={"name": "Dr. Levi"}).status_code == 200
    b = send(web, "b.mp3")
    until(lambda: len(engine.calls) == 2)  # the queue is busy with b, so only the retry writes
    real, count = os.fsync, []

    def full(*args):
        count.append(1)
        if len(count) == write:
            raise OSError(28, "No space left on device")
        real(*args)

    monkeypatch.setattr("murmur.library.os.fsync", full)
    before = json.loads((library.data / a / "info.json").read_text())
    r = web.post(f"/api/files/{a}/again")
    monkeypatch.setattr("murmur.library.os.fsync", real)
    disk = Library(library.root)
    if r.status_code == 507:
        assert disk.files[a] == before and before["speakerNames"] == {"1": "Dr. Levi"}
        assert [x["text"] for x in disk.lines(a)] == LINES == [x["text"] for x in web.get(f"/api/files/{a}").json()["segments"]]
    else:
        assert r.status_code == 200 and write > 1
        assert disk.files[a]["status"] == "queued" and disk.lines(a) == [] == web.get(f"/api/files/{a}").json()["segments"]
    finished(web, engine, b)


@pytest.mark.parametrize("when", ["at once", "at the first save", "at the last save"])
def test_a_retry_that_fails_later_brings_the_old_transcript_back(web, engine, library, monkeypatch, when):
    """The old text, your edits and the speaker names are only given up for a finished new transcript."""
    id, edited, real = send(web, settings={"speakers": "auto"}), ["My edit.", *LINES[1:]], os.fsync
    finished(web, engine, id)
    assert web.post(f"/api/files/{id}/speakers/1", json={"name": "Dr. Levi"}).status_code == 200
    assert web.patch(f"/api/files/{id}", json={"texts": edited, "before": LINES}).status_code == 200

    def full(*args):
        raise OSError(28, "No space left on device")

    engine.error = MemoryError() if when == "at once" else None
    assert web.post(f"/api/files/{id}/again").status_code == 200
    assert "old" not in status(web, id)  # not sent to the page every second
    if when == "at the last save":
        engine.go.release()
        until(lambda: web.get(f"/api/files/{id}").json()["segments"])
    if when != "at once":
        monkeypatch.setattr("murmur.library.os.fsync", full)
    for _ in LINES:
        engine.go.release()
    f = until(lambda: (f := web.get(f"/api/files/{id}").json())["note"] and f)
    monkeypatch.setattr("murmur.library.os.fsync", real)
    assert f["status"] == "done" and "did not work" in f["note"] and ("memory" if when == "at once" else "disk is full") in f["note"]
    assert [x["text"] for x in f["segments"]] == edited and f["speakerNames"] == {"1": "Dr. Levi"}
    assert web.get("/api/search", params={"q": "my edit"}).json()["ids"] == [id]
    assert web.patch(f"/api/files/{id}", json={"name": "New name"}).status_code == 200
    assert "Dr. Levi\nMy edit." in (library.copies / "New name.txt").read_text()
    engine.error, engine.go = None, threading.Semaphore(0)
    assert web.post(f"/api/files/{id}/again").status_code == 200
    f = finished(web, engine, id)
    assert f["note"] == "" and [x["text"] for x in Library(library.root).lines(id)] == LINES


def test_a_first_transcription_that_cannot_be_saved_has_failed(web, engine, monkeypatch):
    """Not to be taken for a retry: there is no earlier transcript."""
    id = send(web)
    engine.go.release()
    until(lambda: web.get(f"/api/files/{id}").json()["segments"])

    def full(*args):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr("murmur.library.os.fsync", full)
    for _ in LINES:
        engine.go.release()
    f = until(lambda: (f := status(web, id))["status"] == "error" and f)
    assert f["note"] == "" and "disk is full" in f["stage"]


def test_a_second_failure_keeps_what_the_first_one_left(web, engine, library):
    id = library.add("a", "a", audio="audio.mp3", status="error", stage="First.")["id"]
    (library.data / id / "audio.mp3").write_bytes(b"x")
    library.save_lines(library.files[id], [{"start": 0.0, "end": 9.0, "text": "Half of it."}])
    engine.error = MemoryError()
    assert web.post(f"/api/files/{id}/again").status_code == 200
    f = until(lambda: "memory" in (f := web.get(f"/api/files/{id}").json())["stage"] and f)
    assert f["status"] == "error" and [x["text"] for x in f["segments"]] == ["Half of it."]


@pytest.mark.skipif(sys.platform == "win32", reason="Unix signals")
def test_shutting_down_the_computer_closes_murmur_properly(tmp_path):
    env = {**os.environ, "MURMUR_HOME": str(tmp_path / "home"), "HOME": str(tmp_path)}
    p = subprocess.Popen([sys.executable, "-m", "murmur", "--no-browser"], env=env)
    try:
        log = lambda: "".join(x.read_text() for x in tmp_path.rglob("murmur.log"))  # noqa: E731
        until(lambda: "on port" in log(), 20)
        p.terminate()
        assert p.wait(10) == 0 and "closed" in log()
    finally:
        p.kill()
