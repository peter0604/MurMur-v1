from murmur.engine.words import Word, join_pieces, sentences


def talk(text, pause_after=None, pause=0.0):
    words, t = [], 0.0
    for w in text.split():
        words.append(Word(w, t, t + 0.3))
        t += 0.4 + (pause if w == pause_after else 0)
    return words


def texts(words):
    return [s["text"] for s in sentences(words)]


def test_pieces_become_words_with_shifted_times():
    words = join_pieces([" The", " tre", "aty", "."], [0.0, 0.4, 0.6, 0.8], [0.2, 0.6, 0.8, 0.9], offset=10)
    assert [w.text for w in words] == ["The", "treaty."]
    assert (words[1].start, words[1].end) == (10.4, 10.9)


def test_numbers_keep_the_space_before_them():
    words = join_pieces([" in", " ", "1", "6", "4", "8", ",", " the"], range(8), range(1, 9))
    assert [w.text for w in words] == ["in", "1648,", "the"]


def test_one_line_per_sentence():
    assert texts(talk("This is power. Is it? Yes!")) == ["This is power.", "Is it?", "Yes!"]


def test_titles_initials_and_abbreviations_do_not_end_a_sentence():
    line = "Dr. J. Cohen compared the U.S. vs. China."
    assert texts(talk(line)) == [line]


def test_long_silence_starts_a_new_line():
    assert texts(talk("so the state then we continue", "state", 2.0)) == ["so the state", "then we continue"]


def test_endless_sentence_is_split_into_short_lines_without_losing_words():
    line = " ".join(f"word{i}" + ("," if i % 17 == 0 else "") for i in range(200))
    out = texts(talk(line))
    assert all(len(t.split()) <= 45 for t in out)
    assert " ".join(out) == line


def test_times_run_forward():
    out = sentences(talk("One. Two three. Four."))
    assert all(a["start"] < a["end"] <= b["start"] for a, b in zip(out, out[1:]))


def test_nothing_said():
    assert sentences([]) == []
