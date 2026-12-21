import av
import numpy as np
import pytest

from murmur.engine.audio import SR, AudioError, load


def make(path, sound, rate=44100, channels=1, codec=None, video=False):
    """Write float samples to a real sound file."""
    with av.open(str(path), "w") as box:
        stream = box.add_stream(codec or {"m4a": "aac", "mp3": "libmp3lame", "wav": "pcm_s16le", "mp4": "aac"}[path.suffix[1:]], rate=rate)
        stream.layout = "stereo" if channels == 2 else "mono"
        if video:
            film = box.add_stream("mpeg4", rate=5)
            film.width, film.height, film.pix_fmt = 64, 64, "yuv420p"
            for _ in range(5):
                box.mux(film.encode(av.VideoFrame.from_ndarray(np.zeros((64, 64, 3), np.uint8), format="rgb24")))
            box.mux(film.encode(None))
        size = stream.codec_context.frame_size or 1024
        for i in range(0, len(sound), size):
            block = np.repeat((sound[i : i + size] * 32767).astype(np.int16), channels)[None]
            frame = av.AudioFrame.from_ndarray(block, format="s16", layout="stereo" if channels == 2 else "mono")
            frame.sample_rate, frame.pts = rate, i
            box.mux(stream.encode(frame))
        box.mux(stream.encode(None))


def tone(seconds, hz=440, rate=44100, level=0.3):
    return np.sin(np.arange(int(seconds * rate)) * 2 * np.pi * hz / rate) * level


def strength(samples, hz):
    """How loud one frequency is, away from the edges."""
    x = samples[SR // 2 : -SR // 2].astype(float) / 32768
    return abs(np.exp(-2j * np.pi * hz * np.arange(len(x)) / SR) @ x) * 2 / len(x)


@pytest.mark.parametrize("name, channels, video", [("a.m4a", 1, False), ("a.mp3", 2, False), ("a.wav", 2, False), ("a.mp4", 1, True)])
def test_usual_files(tmp_path, name, channels, video):
    make(tmp_path / name, tone(3), channels=channels, video=video)
    x = load(tmp_path / name)
    assert x.dtype == np.int16 and abs(len(x) / SR - 3) < 0.1
    assert abs(strength(x, 440) - 0.3) < 0.03


def test_restore_removes_hum_and_lifts_a_quiet_voice(tmp_path):
    make(tmp_path / "a.wav", tone(4, 50, level=0.2) + tone(4, 1000, level=0.01))
    before, after = load(tmp_path / "a.wav"), load(tmp_path / "a.wav", restore=True)
    assert abs(len(after) - len(before)) < SR * 0.1
    assert strength(after, 50) < strength(before, 50) / 20
    assert strength(after, 1000) > strength(before, 1000) * 2


def test_a_recording_cut_off_half_way_still_gives_what_is_there(tmp_path):
    make(tmp_path / "a.mp3", tone(10))
    whole = (tmp_path / "a.mp3").read_bytes()
    (tmp_path / "half.mp3").write_bytes(whole[: len(whole) // 2])
    assert 4 < len(load(tmp_path / "half.mp3")) / SR < 6


def test_a_damaged_spot_does_not_lose_the_rest(tmp_path):
    make(tmp_path / "a.mp3", tone(10))
    whole = bytearray((tmp_path / "a.mp3").read_bytes())
    middle = len(whole) // 2
    whole[middle : middle + 2000] = bytes(np.random.default_rng(0).integers(0, 256, 2000, np.uint8))
    (tmp_path / "bad.mp3").write_bytes(whole)
    assert len(load(tmp_path / "bad.mp3")) / SR > 9


def test_two_recordings_joined_into_one_file(tmp_path):
    """Mono at one rate, then stereo at another."""
    make(tmp_path / "a.mp3", tone(3), rate=44100)
    make(tmp_path / "b.mp3", tone(3, hz=1000, rate=48000), rate=48000, channels=2)
    (tmp_path / "ab.mp3").write_bytes((tmp_path / "a.mp3").read_bytes() + (tmp_path / "b.mp3").read_bytes())
    sound = load(tmp_path / "ab.mp3")
    assert 5.8 < len(sound) / SR < 6.3
    assert strength(sound[: 3 * SR], 440) > 0.2 and strength(sound[3 * SR :], 1000) > 0.2


@pytest.mark.parametrize("content", [b"", b"not a recording at all" * 100])
def test_not_a_recording(tmp_path, content):
    (tmp_path / "x.mp3").write_bytes(content)
    with pytest.raises(AudioError):
        load(tmp_path / "x.mp3")


def test_video_without_sound(tmp_path):
    with av.open(str(tmp_path / "v.mp4"), "w") as box:
        film = box.add_stream("mpeg4", rate=5)
        film.width, film.height, film.pix_fmt = 64, 64, "yuv420p"
        box.mux(film.encode(av.VideoFrame.from_ndarray(np.zeros((64, 64, 3), np.uint8), format="rgb24")))
        box.mux(film.encode(None))
    with pytest.raises(AudioError, match="no sound"):
        load(tmp_path / "v.mp4")


def test_a_long_file_can_be_cancelled_and_reports_progress(tmp_path):
    make(tmp_path / "a.mp3", tone(60))
    seen = []
    load(tmp_path / "a.mp3", on_progress=seen.append)
    assert seen and seen == sorted(seen) and seen[-1] <= 1

    def stop():
        raise KeyboardInterrupt

    with pytest.raises(KeyboardInterrupt):
        load(tmp_path / "a.mp3", check=stop)
