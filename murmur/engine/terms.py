"""Course terms: after transcribing, a word or phrase that sounds like one of the terms gets the term's spelling.

A term can be Latin ("Morgenthau"), a pair ("Knesset = כנסת": spelled Knesset, with the Hebrew added after its first
mention), or Hebrew alone ("הסתדרות": matched by its consonants, Hebrew added after the first mention). Anything more in
an entry is your own note and changes nothing ("NATO = North Atlantic Treaty Organization": the full name stays as it was said).
"""
import re
import unicodedata
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

MOST_TERMS = 80
HEBREW = re.compile("[א-ת]")
HEBREW_SOUNDS = dict(zip("בגדזחטכךלמםנןספףצץקרשת", "BGDSKTKKLMMNNSPPSSKRST"))


@lru_cache
def _common_words():
    return frozenset((Path(__file__).parent.parent / "data" / "common_words.txt").read_text().split())


def is_common(word):
    """An everyday word, also with an ending ("stalling")."""
    word, words = re.sub(r"[^\w'’-]", "", word), _common_words()
    return word in words or (word.islower() and any(word.endswith(e) and len(word) - len(e) > 2 and word[: -len(e)] in words for e in ("s", "es", "ed", "ing")))


def _plain(s):
    s = "".join(c for c in unicodedata.normalize("NFD", s) if not unicodedata.combining(c))
    return re.sub("[^a-z]", "", s.lower())


def _swap(s, *pairs):
    for a, b in pairs:
        s = re.sub(a, b, s)
    return s


def sound_key(s):
    """Spellings that sound alike get (nearly) the same key."""
    return _swap(
        _plain(s), ("ph", "f"), ("ck", "k"), ("c(?=[eiy])", "s"), ("[cq]", "k"), ("x", "ks"), ("z", "s"), ("th", "t"), ("sch", "sk"),
        ("([bdfgkmnprstvl])h", r"\1"), ("w", "v"), ("y", "i"), ("oo|ou", "u"), ("ee|ea|ie", "i"), ("ai|ei|ay|ey", "e"), (r"(.)\1+", r"\1"),
    )


def _hebrew_consonants(s):
    return re.sub(r"(.)\1+", r"\1", "".join(HEBREW_SOUNDS.get(c, "") for c in s))


def _latin_consonants(s):
    s = _swap(_plain(s), ("sh", "s"), ("ch|kh", "k"), ("ph|f", "p"), ("[vw]", "b"), ("[cqx]", "k"), ("tz|ts|z", "s"), ("th", "t"), ("[aeiouyh]", ""))
    return re.sub(r"(.)\1+", r"\1", s.upper())


def distance(a, b):
    """Edit distance between two strings."""
    row = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        last, row[0] = row[0], i
        for j, y in enumerate(b, 1):
            last, row[j] = row[j], min(row[j] + 1, row[j - 1] + 1, last + (x != y))
    return row[-1]


@dataclass(eq=False)
class Term:
    latin: str | None
    hebrew: str | None

    def __post_init__(self):
        self.size = len((self.latin or self.hebrew).split())
        self.plain = _plain(self.latin or "")
        self.key = sound_key(self.latin) if self.latin else _hebrew_consonants(self.hebrew)


def parse(text):
    """Terms from what was typed in the box: commas, semicolons or new lines between them."""
    out = []
    for raw in re.split(r"[,;\n]+", text or ""):
        parts = [p.strip() for p in raw.split("=") if p.strip()]
        term = (next((p for p in parts if not HEBREW.search(p)), None), next((p for p in parts if HEBREW.search(p)), None))
        if any(term):
            out.append(Term(*term))
    return [t for t in out if len(t.key) >= 3][:MOST_TERMS]


class Fixer:
    """Call it on each line in order. It remembers which terms already had their Hebrew shown."""

    def __init__(self, text, already=()):
        self.terms = parse(text)
        self.noted = {t for t in self.terms if t.hebrew and any(f"({t.hebrew})" in line for line in already)}

    def __call__(self, line):
        tokens = line.split()
        used = set()
        for term in self.terms:
            for size in ([term.size, term.size + 1, term.size - 1] if term.latin else [term.size]):
                if size < 1:
                    continue
                for at in range(len(tokens) - size + 1):
                    span = range(at, at + size)
                    if used.isdisjoint(span) and all(tokens[i] for i in span):
                        self._try(term, tokens, span, used)
        return " ".join(t for t in tokens if t)

    def _try(self, term, tokens, span, used):
        raw = " ".join(tokens[i] for i in span)
        lead, core, tail = re.fullmatch(r"([\W\d_]*)(.*?)((?:['’]s)?[\W\d_]*)", raw, re.S).groups()
        plain = _plain(core)
        if not plain:
            return
        # Never touched: everyday words ("marks" is not Marx, "social contact" is not a social contract) and longer forms
        # of the term itself (Habsburgs, prime ministers). But several capitals in a row are a name: "John Lock" is Locke.
        words = core.split()
        name = len(words) > 1 and all(w[0].isupper() for w in words)
        everyday = (all(map(is_common, words)) and not name) or (term.plain and plain != term.plain and plain.startswith(term.plain))
        if not term.latin:
            key = _latin_consonants(core)
            close = distance(key, term.key) <= 1 and abs(len(key) - len(term.key)) <= 1 if len(term.key) >= 4 else key == term.key
            spelled = core if close and not everyday else None
        elif plain == term.plain:  # already right: at most fix the capitals, and keep other terms off these words
            used.update(span)
            capitals = term.latin[0].isupper() and not (len(span) == 1 and is_common(core))
            spelled = term.latin if capitals else core
        else:
            key = sound_key(core)
            alike = 1 - distance(key, term.key) / max(len(key), len(term.key), 1)
            need = 0.78 if len(term.key) >= 8 else 0.84 if len(term.key) >= 5 else 1.01
            near = abs(len(plain) - len(term.plain)) <= max(2, len(term.plain) * 0.35)
            spelled = term.latin if alike >= need and near and not everyday else None
        if spelled is None:
            return
        used.update(span)
        owner = re.match(r"(?:['’]s)?", tail).group()
        note = ""
        if term.hebrew and term not in self.noted:
            self.noted.add(term)
            note = f" ({term.hebrew})"
        tokens[span[0]] = lead + spelled + owner + note + tail[len(owner) :]
        for i in span[1:]:
            tokens[i] = ""
