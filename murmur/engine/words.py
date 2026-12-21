"""Word pieces from the speech model -> words -> sentences with times."""
from dataclasses import dataclass

LONG_PAUSE = 1.5  # a silence this long inside a sentence starts a new line
MOST_WORDS = 45  # a line longer than this is split at a comma or pause, so clicking it still lands close
ABBREVIATIONS = {"mr.", "mrs.", "ms.", "dr.", "prof.", "st.", "vs.", "etc.", "e.g.", "i.e.", "u.s.", "u.k.", "u.n.", "e.u.", "no.", "sr.", "jr."}


@dataclass
class Word:
    text: str
    start: float
    end: float


def join_pieces(pieces, starts, ends, offset=0.0):
    """Model tokens (a leading space marks a new word) to Words, times shifted by `offset` seconds."""
    words, new = [], True
    for piece, s, e in zip(pieces, starts, ends):
        text = piece.strip()
        new = new or piece.startswith(" ")  # numbers come as a lone space, then the digits
        if not text:
            continue
        if words and not new:
            words[-1].text += text
            words[-1].end = max(words[-1].end, offset + e)
        else:
            words.append(Word(text, offset + s, offset + e))
        new = False
    return words


def _ends_sentence(word):
    t = word.text.rstrip("\"')]”’")
    return t.endswith(("?", "!", "…")) or (t.endswith(".") and t.lower() not in ABBREVIATIONS and not (len(t) == 2 and t[0].isupper()))


def split_sentences(words):
    """Words grouped into sentences: a list of lists."""
    lines, line = [], []
    for i, w in enumerate(words):
        line.append(w)
        following = words[i + 1] if i + 1 < len(words) else None
        if following is None or _ends_sentence(w) or following.start - w.end >= LONG_PAUSE:
            lines += _split_long(line)
            line = []
    return lines


def to_line(words, **extra):
    """{start, end, text} for a run of words."""
    start = words[0].start
    return {"start": round(start, 2), "end": round(max(words[-1].end, start + 0.1), 2), "text": " ".join(w.text for w in words), **extra}


def sentences(words):
    """One line per sentence."""
    return [to_line(x) for x in split_sentences(words)]


def _split_long(line):
    if len(line) <= MOST_WORDS:
        return [line]
    # the best break is near the middle, after a comma or at a pause
    mid = len(line) / 2

    def cost(k):
        gap = line[k].start - line[k - 1].end
        return abs(k - mid) / mid - (0.5 if line[k - 1].text.endswith((",", ";", ":")) else 0) - min(gap, 1.0)

    k = min(range(5, len(line) - 4), key=cost)
    return _split_long(line[:k]) + _split_long(line[k:])
