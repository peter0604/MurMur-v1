import re
import subprocess
from pathlib import Path

import pytest

from murmur.engine.terms import Fixer, parse


def fix(terms, line):
    return Fixer(terms)(line)


@pytest.mark.parametrize(
    "terms, heard, want",
    [
        ("Morgenthau", "Hans Morgantau wrote it.", "Hans Morgenthau wrote it."),
        ("Morgenthau", "Hans Morgan Thau wrote it.", "Hans Morgenthau wrote it."),
        ("Morgenthau", "Morgantau's book, again", "Morgenthau's book, again"),
        ("Thucydides", '"Thucidides," he said', '"Thucydides," he said'),
        ("Marx", "He marks the exam.", "He marks the exam."),
        ("Concert of Europe", "the concert of Europe held", "the Concert of Europe held"),
        ("realpolitik", "This is reelpolitik, right?", "This is realpolitik, right?"),
        ("Concert of Europe", "the concept of Europe changed", "the concept of Europe changed"),
        ("social contract", "less social contact", "less social contact"),
        ("Cold War", "The cold was terrible.", "The cold was terrible."),
        ("prime minister", "Two prime ministers met.", "Two prime ministers met."),
        ("Habsburg", "The Habsburgs ruled.", "The Habsburgs ruled."),
        ("Westphalia", "the Westphalian order", "the Westphalian order"),
        ("John Locke", "Then John Lock wrote it.", "Then John Locke wrote it."),
        ("Stalin", "He was stalling again.", "He was stalling again."),
        ("Morgenthau", "In the morning they thought.", "In the morning they thought."),
        ("", "Nothing changes.", "Nothing changes."),
        ("Morgenthau", "", ""),
    ],
)
def test_latin_terms(terms, heard, want):
    assert fix(terms, heard) == want


def test_hebrew_is_added_once_after_the_first_mention():
    f = Fixer("Knesset = כנסת")
    assert f("The Kneset voted.") == "The Knesset (כנסת) voted."
    assert f("The Knesset voted again.") == "The Knesset voted again."


def test_hebrew_is_not_added_again_when_a_file_is_resumed():
    assert Fixer("Knesset = כנסת", already=["The Knesset (כנסת) voted."])("The Knesset left.") == "The Knesset left."


def test_hebrew_alone_matches_by_sound():
    assert fix("הסתדרות", "The Histadrut was founded in 1920.") == "The Histadrut (הסתדרות) was founded in 1920."


def test_box_accepts_commas_semicolons_and_lines():
    assert [t.latin or t.hebrew for t in parse("Marx, Weber; Hobbes\nכנסת, , x")] == ["Marx", "Weber", "Hobbes", "כנסת"]


def test_an_explanation_after_a_term_is_not_a_spelling():
    line = "The North Atlantic Treaty Organization, NATO, was founded in 1949."
    assert fix("NATO = North Atlantic Treaty Organization", line) == line


def test_same_answers_as_the_browser_version(tmp_path):
    """The browser version's rules were tested on real lectures. The Python ones agree with them, except that they also
    leave everyday phrases and longer forms of a term alone (tested above)."""
    root = Path(__file__).parent.parent
    src = (root / "worker.js").read_text()
    start, end = src.index("const deaccent"), src.index("// OpenAI's reference decoder")
    lines = [
        "Hans Morgantau and Kenneth Walls argued.", "The Kneset passed it; the Knesset's vote.", "Histadrut leaders met Ben Gurion.",
        "reelpolitik is not Realpolitik", "Thucidides, Thucydidis and lucid ideas", "He marks Marks's marx", "a plain sentence 1648 (yes).",
        "the concert of Europe", "mapai and Mapam", "Westfalia and Vestphalia",
    ]  # fmt: skip
    terms = ["Morgenthau", "Waltz", "Knesset = כנסת", "הסתדרות", "Ben-Gurion", "realpolitik", "Thucydides", "Marx", "Concert of Europe", "Mapai = מפא״י", "Westphalia"]
    import json

    js = tmp_path / "t.js"
    js.write_text(
        src[start:end]
        + "const C = new Set(require('fs').readFileSync(process.argv[2], 'utf8').split(/\\s+/));\n"
        + "const f = makeFixer(" + json.dumps(terms) + ", w => C.has(w.replace(/[^\\p{L}'’-]/gu, '')));\n"
        + "console.log(JSON.stringify(" + json.dumps(lines) + ".map(l => f(l))));"
    )  # fmt: skip
    out = subprocess.run(["node", js, root / "murmur/data/common_words.txt"], capture_output=True, text=True, check=True).stdout
    f = Fixer(", ".join(terms))
    assert [f(re.sub(r"\s+", " ", x)) for x in lines] == json.loads(out)
