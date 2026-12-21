"""Who is speaking: a voice fingerprint for every 2 s of speech, grouped into people."""
import math

import kaldi_native_fbank as knf
import numpy as np

from .audio import SR, clip
from .speech import quietest
from .words import split_sentences, to_line

WIN, HOP, FRAME = 2.0, 1.5, 0.1  # seconds
CORE = 700  # at most this many fingerprints are grouped directly; the rest join the nearest voice
LEAST_WORDS = 5  # a speaker needs this many words inside someone else's sentence to get a line of their own
AUTO_STOP = 0.32  # "detect automatically": stop merging when the closest voices are less alike than this


def _unit(v):
    return v / (np.linalg.norm(v, axis=-1, keepdims=True) + 1e-9)


def _fbank(sound):
    o = knf.FbankOptions()
    o.frame_opts.samp_freq = SR
    o.frame_opts.dither = 0
    o.frame_opts.window_type = "hamming"
    o.frame_opts.snip_edges = True
    o.mel_opts.num_bins = 80
    f = knf.OnlineFbank(o)
    f.accept_waveform(SR, (sound * 32768).tolist())
    f.input_finished()
    x = np.stack([f.get_frame(i) for i in range(f.num_frames_ready)])
    return x - x.mean(axis=0)


def fingerprint(sound, session):
    """256 numbers (length 1) describing the voice in a piece of sound."""
    return _unit(session.run(None, {"input_features": _fbank(sound)[None].astype(np.float32)})[0][0])


def group(prints, weights, count="auto"):
    """Average-linkage clustering of fingerprints. Returns a label (1, 2, ...) for each, by first appearance."""
    prints = np.asarray(prints, np.float32)
    n = len(prints)
    sim = prints @ prints.T
    np.fill_diagonal(sim, -np.inf)
    size = np.array(weights, float)
    members = {i: [i] for i in range(n)}
    while len(members) > 1 and not (count != "auto" and len(members) <= count):
        a, b = sorted(divmod(int(np.argmax(sim)), n))
        if count == "auto" and sim[a, b] < AUTO_STOP:
            break
        merged = (size[a] * sim[a] + size[b] * sim[b]) / (size[a] + size[b])
        merged[a] = -np.inf
        sim[a], sim[:, a] = merged, merged
        sim[b], sim[:, b] = -np.inf, -np.inf
        size[a] += size[b]
        members[a] += members.pop(b)
    groups = list(members.items())
    if count == "auto" and len(groups) > 1:  # a voice under 3% of the speech is noise: fold it into the most similar big one
        big = [(k, m) for k, m in groups if size[k] >= 0.03 * size[list(members)].sum()]
        if big:
            centre = _unit(np.stack([prints[m].sum(axis=0) for _, m in big]))
            for k, m in groups:
                if not any(k == j for j, _ in big):
                    big[int(np.argmax(centre @ prints[m].sum(axis=0)))][1].extend(m)
            groups = big
    label = np.zeros(n, int)
    for i, (_, m) in enumerate(sorted(groups, key=lambda g: min(g[1])), 1):
        label[m] = i
    return label


def find_speakers(samples, speech, session, count="auto", on_progress=None, check=None):
    """(turns, prints): turns = [(start, end, speaker)], prints = {speaker: fingerprint}."""
    wins = _windows(speech)
    if not wins:
        return [(s, e, 1) for s, e in speech], {}
    prints = []
    for i, (s, e) in enumerate(wins):
        if check:
            check()
        prints.append(fingerprint(clip(samples, s * SR, e * SR), session))
        if on_progress and i % 10 == 0:
            on_progress((i + 1) / len(wins))
    prints, length = np.stack(prints), np.array([e - s for s, e in wins])

    core = np.unique(np.linspace(0, len(wins) - 1, min(CORE, len(wins))).astype(int))
    core_label = group(prints[core], length[core], count)
    centre = _unit(np.stack([prints[core][core_label == k].sum(axis=0) for k in range(1, core_label.max() + 1)]))
    label = np.argmax(prints @ centre.T, axis=1) + 1
    label[core] = core_label

    # every 0.1 s goes to the voice most of its windows belong to, the middle of a window counting most
    votes = np.zeros((math.ceil(len(samples) / SR / FRAME) + 1, len(centre) + 1))
    for (s, e), k in zip(wins, label):
        f = np.arange(int(s / FRAME), min(len(votes), math.ceil(e / FRAME)))
        votes[f, k] += 1 - 0.6 * np.abs((f + 0.5) * FRAME - (s + e) / 2) / ((e - s) / 2)
    who = np.where(votes.any(axis=1), votes.argmax(axis=1), 0)

    turns = []
    for s, e in speech:
        turns += _split_by_voice(samples, s, e, who)
    turns = _name_short_ones(turns)
    order = {k: i for i, k in enumerate(dict.fromkeys(k for _, _, k in turns), 1)}
    turns = [(s, e, order[k]) for s, e, k in turns]
    voice = {order[k]: _unit((prints[label == k] * length[label == k, None]).sum(axis=0)) for k in order if (label == k).any()}
    return turns, voice


def _windows(speech):
    blocks = []
    for s, e in speech:
        if blocks and s - blocks[-1][1] < 0.5:
            blocks[-1][1] = e
        else:
            blocks.append([s, e])
    out = []
    for s, e in blocks:
        if e - s < 0.8:
            continue
        if e - s <= WIN + 0.5:
            out.append((s, e))
            continue
        t = s
        while t + WIN <= e:
            out.append((t, t + WIN))
            t += HOP
        if e - out[-1][1] > 0.4:
            out.append((e - WIN, e))
    return out


def _split_by_voice(samples, start, end, who):
    """Cut one stretch of speech where the voice changes. A change shorter than 1 s is not believed."""
    f0 = int(start / FRAME)
    f1 = max(f0 + 1, math.ceil(end / FRAME))
    runs = []
    for f in range(f0, f1):
        k = int(who[min(f, len(who) - 1)])
        if runs and runs[-1][0] == k:
            runs[-1][2] = f + 1
        else:
            runs.append([k, f, f + 1])
    while len(runs) > 1:
        i = next((i for i, (k, a, b) in enumerate(runs) if not k or (b - a) * FRAME < 1.0), None)
        if i is None:
            break
        left, right = (runs[i - 1] if i else None), (runs[i + 1] if i + 1 < len(runs) else None)
        into = right if left is None else left if right is None else max(left, right, key=lambda r: r[2] - r[1])
        into[1], into[2] = min(into[1], runs[i][1]), max(into[2], runs[i][2])
        del runs[i]
        for j in range(len(runs) - 1, 0, -1):
            if runs[j][0] == runs[j - 1][0]:
                runs[j - 1][2] = runs[j][2]
                del runs[j]
    out, at = [], start
    for i, (k, _, b) in enumerate(runs):
        to = end if i == len(runs) - 1 else quietest(samples, (b * FRAME - 0.4) * SR, (b * FRAME + 0.4) * SR) / SR
        if to - at > 0.05:
            out.append((at, to, k))
        at = to
    return out


def _name_short_ones(turns):
    """Speech too short for a fingerprint belongs to the nearest known voice."""
    known = [t for t in turns if t[2]]
    if not known:
        return [(s, e, 1) for s, e, _ in turns]
    return [(s, e, k or min(known, key=lambda t: abs(t[0] - s))[2]) for s, e, k in turns]


def label_lines(words, turns):
    """One line per sentence, each with its speaker. A sentence is only cut in two when both people say a real part of it:
    the sound of a voice places a change of speaker a word or two early or late."""
    out = []
    for line in split_sentences(words):
        runs = []  # [speaker, first word, last word + 1]
        for i, w in enumerate(line):
            k = _speaker_at(turns, w)
            if runs and runs[-1][0] == k:
                runs[-1][2] = i + 1
            else:
                runs.append([k, i, i + 1])
        while len(runs) > 1:
            i = min(range(len(runs)), key=lambda i: runs[i][2] - runs[i][1])
            if runs[i][2] - runs[i][1] >= LEAST_WORDS:
                break
            near = [j for j in (i - 1, i + 1) if 0 <= j < len(runs)]
            runs[i][0] = runs[max(near, key=lambda j: runs[j][2] - runs[j][1])][0]
            joined = [runs[0]]
            for r in runs[1:]:
                if r[0] == joined[-1][0]:
                    joined[-1][2] = r[2]
                else:
                    joined.append(r)
            runs = joined
        out += [to_line(line[a:b], speaker=k) for k, a, b in runs]
    return out


def _speaker_at(turns, word):
    overlap = [(min(word.end, e) - max(word.start, s), k) for s, e, k in turns]
    best = max(overlap, default=(0, 1))
    if best[0] > 0:
        return best[1]
    mid = (word.start + word.end) / 2
    return min(turns, key=lambda t: max(t[0] - mid, mid - t[1]))[2] if turns else 1
