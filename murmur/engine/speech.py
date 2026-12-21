"""Find where people speak, and cut the recording into pieces for the speech model."""
import math

import numpy as np

from .audio import SR, clip

SPEECH_P0 = 0.75  # a moment counts as speech when P(nobody speaks) is under this; high on purpose, to keep quiet questions
STEP = 0.02  # seconds per decision


def find_speech(samples, session, on_progress=None, check=None):
    """[(start, end)] in seconds. The model hears 10 s windows, 5 s apart; each window's middle 5 s is trusted."""
    total = len(samples) / SR
    n = math.ceil(total / STEP)
    speech = np.zeros(n, bool)
    c = 0
    while c * 5 < total:
        if check:
            check()
        a, b = c * 5, min(total, c * 5 + 10)
        part = clip(samples, a * SR, b * SR)
        if len(part) < SR // 4:
            break
        logits = session.run(None, {"input_values": part[None, None]})[0][0]
        logits = logits - logits.max(axis=1, keepdims=True)
        p = np.exp(logits)
        silent = p[:, 0] / p.sum(axis=1)
        frame = len(part) / len(silent) / SR
        lo, hi = (0 if c == 0 else a + 2.5), (total if b >= total else a + 7.5)
        g = np.arange(int(lo / STEP), min(n, math.ceil(hi / STEP)))
        speech[g] = silent[np.clip(((g * STEP - a) / frame).astype(int), 0, len(silent) - 1)] < SPEECH_P0
        if on_progress and c % 6 == 0:
            on_progress(min(1.0, b / total))
        c += 1
    return regions(speech)


def regions(speech, step=STEP, gap=0.3, shortest=0.2):
    """Runs of True as (start, end) seconds: pauses up to `gap` are filled in, then runs under `shortest` are dropped."""
    edges = np.flatnonzero(np.diff(np.concatenate([[0], np.asarray(speech, np.int8), [0]])))
    runs = []
    for s, e in edges.reshape(-1, 2):
        if runs and s - runs[-1][1] <= round(gap / step):
            runs[-1][1] = e
        else:
            runs.append([s, e])
    return [(float(s * step), float(e * step)) for s, e in runs if e - s >= round(shortest / step)]


def quietest(samples, lo, hi):
    """The quietest 50 ms between two sample positions (its middle)."""
    lo, hi = max(0, int(lo)), min(len(samples), int(hi))
    hop = SR // 20
    if hi - lo <= hop:
        return (lo + hi) // 2
    x = samples[lo:hi].astype(np.float64) ** 2
    total = np.concatenate([[0], np.cumsum(x)])
    starts = np.arange(0, len(x) - hop, hop // 2)
    return int(lo + starts[np.argmin(total[starts + hop] - total[starts])] + hop // 2)


def make_windows(samples, speech, longest):
    """[(start, end)] sample positions covering all the speech, each at most `longest` seconds.

    Silences over 2 s are left out. Long stretches are cut where people pause, close to an even split.
    """
    blocks = []
    for s, e in speech:
        if blocks and s - blocks[-1][1] < 2:
            blocks[-1][1] = e
        else:
            blocks.append([s, e])
    pauses = [((a[1] + b[0]) / 2, b[0] - a[1]) for a, b in zip(speech, speech[1:]) if b[0] - a[1] >= 0.25]
    out = []
    for i, (bs, be) in enumerate(blocks):
        # a little air on both sides, but never into the neighbouring block
        left = (blocks[i - 1][1] + bs) / 2 if i else 0
        right = (be + blocks[i + 1][0]) / 2 if i + 1 < len(blocks) else len(samples) / SR
        at, end = max(left, bs - 0.3), min(right, be + 0.3)
        while end - at > longest:
            pieces = math.ceil((end - at) / (longest * 0.9))
            target = at + (end - at) / pieces
            lo, hi = max(at + 0.4 * (target - at), target - 8), min(at + longest, target + 4)
            near = [p for p in pauses if lo < p[0] < hi]
            if near:
                cut = min(near, key=lambda p: abs(p[0] - target) - 4 * p[1])[0]
            else:
                cut = quietest(samples, max(lo, target - 3) * SR, min(hi, target + 3) * SR) / SR
            out.append((int(at * SR), int(cut * SR)))
            at = cut
        out.append((int(at * SR), min(len(samples), int(end * SR))))
    return out
