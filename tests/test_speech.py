import numpy as np

from murmur.engine.audio import SR
from murmur.engine.speech import make_windows, quietest, regions


def noise(seconds):
    return (np.random.default_rng(0).normal(size=int(seconds * SR)) * 3000).astype(np.int16)


def test_short_pauses_are_filled_and_clicks_dropped():
    s = np.zeros(500, bool)
    s[50:100] = s[110:200] = True  # a 0.2 s pause between them
    s[300:305] = True  # a 0.1 s click
    assert regions(s) == [(1.0, 4.0)]


def test_speech_up_to_the_very_end():
    assert regions(np.ones(50, bool)) == [(0.0, 1.0)]
    assert regions(np.zeros(50, bool)) == []


def test_quietest_moment():
    x = noise(2)
    x[SR : SR + 1600] = 0
    assert SR <= quietest(x, 0, 2 * SR) <= SR + 1600


def check(samples, speech, windows, longest):
    assert all(0 <= s < e <= len(samples) for s, e in windows)
    assert all(e - s <= longest * SR + 1 for s, e in windows)
    assert all(a[1] <= b[0] for a, b in zip(windows, windows[1:])), "pieces overlap: words would be written twice"
    for s, e in speech:
        for t in np.arange(s, e, 0.05):
            assert any(a <= t * SR <= b for a, b in windows), f"speech at {t:.2f} s is in no piece"


def test_every_bit_of_speech_is_in_exactly_one_piece():
    x = noise(400)
    r = np.random.default_rng(3)
    for _ in range(20):
        speech, t = [], float(r.uniform(0, 5))
        while t < 380:
            d = float(r.choice([0.3, 2, 8, 50]) * r.uniform(0.7, 1.3))
            speech.append((t, min(399.9, t + d)))
            t += d + float(r.choice([0.31, 0.6, 2.1, 9]))
        check(x, speech, make_windows(x, speech, 30), 30)


def test_nonstop_talking_is_cut_where_it_is_quietest():
    x = noise(100)
    x[int(27 * SR) : int(27.2 * SR)] = 0
    w = make_windows(x, [(0.0, 100.0)], 30)
    check(x, [(0.0, 100.0)], w, 30)


def test_cuts_prefer_real_pauses():
    x = noise(50)
    w = make_windows(x, [(0.0, 24.0), (24.6, 50.0)], 30)
    assert abs(w[0][1] / SR - 24.3) < 0.01
