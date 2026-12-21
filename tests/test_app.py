"""The queue, the files on disk and the web server together, with a stand-in for the speech engine."""
import json
import time

import numpy as np
import pytest

from murmur import voicebook
from murmur.engine.audio import AudioError
from murmur.jobs import Jobs
from murmur.library import Library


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
    assert web.patch(f"/api/files/{id}", json={"texts": ["Kant  said so.", "", "Line 3."]}).status_code == 200
    assert web.get("/api/search", params={"q": "KANT"}).json()["ids"] == [id]
    assert web.get("/api/search", params={"q": "line 2"}).json()["ids"] == []
    folder = web.post("/api/folders", json={"name": "A/B: intro"}).json()["id"]
    web.patch(f"/api/files/{id}", json={"name": "Week 1: Kant?", "folder": folder})
    copies = [str(p.relative_to(library.copies)) for p in library.copies.rglob("*.txt")]
    assert copies == ["A_B_ intro/Week 1_ Kant_.txt"]
    assert "Kant said so. Line 3." in (library.copies / copies[0]).read_text()
    assert web.patch(f"/api/files/{id}", json={"texts": ["one"]}).status_code == 409  # stale page
    web.delete(f"/api/files/{id}")
    assert list(library.copies.rglob("*")) == []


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
    r = web.patch(f"/api/files/{id}", json={"texts": ["a", "b", "c"]})
    assert r.status_code == 507 and "disk is full" in r.json()["error"]
    assert (library.data / id / "lines.json").read_text() == before
    assert not list(library.data.rglob("*.new"))
