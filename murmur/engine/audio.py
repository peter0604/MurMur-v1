"""Read any audio or video file as 16 kHz mono sound."""
import os
from fractions import Fraction

import av
import numpy as np
from av.audio.resampler import AudioResampler

SR = 16000

# "Restore audio": cut rumble, mains hum and hiss, lift the speech range, even out the volume.
RESTORE = [
    ("highpass", "f=90"),
    ("bandreject", "f=50:t=q:w=8"),
    ("lowpass", "f=7000"),
    ("equalizer", "f=2500:t=q:w=1:g=4"),
    ("acompressor", "threshold=0.025:ratio=6:makeup=4"),
    ("alimiter", "limit=0.95"),
]


class AudioError(Exception):
    """The file has no sound in it, or cannot be read."""


def _restore_graph():
    graph = av.filter.Graph()
    chain = [graph.add_abuffer(sample_rate=SR, format="s16", layout="mono", time_base=f"1/{SR}")]
    chain += [graph.add(name, args) for name, args in RESTORE]
    chain += [graph.add("aformat", f"sample_fmts=s16:sample_rates={SR}:channel_layouts=mono"), graph.add("abuffersink")]
    graph.link_nodes(*chain).configure()
    return graph


def load(path, restore=False, on_progress=None, check=None):
    """The whole recording as int16 samples at 16 kHz (about 115 MB an hour).

    check() is called now and then so a pause or cancel can interrupt a long file.
    """
    parts, done, bad = [], 0, 0
    try:
        with av.open(os.fspath(path)) as box:
            if not box.streams.audio:
                raise AudioError("There is no sound in this file.")
            stream = box.streams.audio[0]
            total = float(stream.duration * stream.time_base) if stream.duration else (box.duration or 0) / av.time_base
            to16k, kind = AudioResampler(format="s16", layout="mono", rate=SR), None
            graph = _restore_graph() if restore else None

            def take(frame):
                nonlocal done
                for out in to16k.resample(frame):
                    if graph is None:
                        parts.append(out.to_ndarray().reshape(-1).copy())
                    else:
                        out.pts, out.time_base = done, Fraction(1, SR)
                        graph.push(out)
                        drain()
                    done += out.samples

            def drain():
                while True:
                    try:
                        parts.append(graph.pull().to_ndarray().reshape(-1).copy())
                    except (av.error.BlockingIOError, av.error.EOFError):
                        return

            n = 0
            for packet in box.demux(stream):
                try:
                    frames = packet.decode()
                except av.error.InvalidDataError:
                    bad += 1  # a damaged spot: skip it, keep the rest of the lecture
                    continue
                for frame in frames:
                    if kind not in (None, kind := (frame.format.name, frame.layout.name, frame.sample_rate)):  # recordings joined into one file
                        take(None)
                        to16k = AudioResampler(format="s16", layout="mono", rate=SR)
                    frame.pts = None
                    take(frame)
                n += 1
                if n % 500 == 0:
                    if check:
                        check()
                    if on_progress and total:
                        on_progress(min(1.0, done / SR / total))
            take(None)
            if graph is not None:
                graph.push(None)
                drain()
    except av.error.FFmpegError as e:
        raise AudioError("This file could not be read. It may be damaged, or not an audio or video file.") from e
    samples = np.concatenate(parts) if parts else np.zeros(0, np.int16)
    if not len(samples):
        raise AudioError("There is no sound in this file.")
    return samples


def clip(samples, start, end):
    """Samples start..end as the -1..1 floats the models expect."""
    return samples[max(0, int(start)) : int(end)].astype(np.float32) / 32768
