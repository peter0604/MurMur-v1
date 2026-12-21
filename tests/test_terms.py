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
        ("realpolitik", "This is real politic, right?", "This is realpolitik, right?"),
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


def test_same_answers_as_the_browser_version(tmp_path):
    """The browser version's rules were tested on real lectures; the Python ones must agree with them."""
    root = Path(__file__).parent.parent
    src = (root / "worker.js").read_text()
    start, end = src.index("const deaccent"), src.index("// OpenAI's reference decoder")
    lines = [
        "Hans Morgantau and Kenneth Walls argued.", "The Kneset passed it; the Knesset's vote.", "Histadrut leaders met Ben Gurion.",
        "real politic is not Realpolitik", "Thucidides, Thucydidis and lucid ideas", "He marks Marks's marx", "a plain sentence 1648 (yes).",
        "the Concert of Your Up", "mapai and Mapam", "Westfalia, West failure, Westphalian order",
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
