import numpy as np

from murmur.engine.voices import group, label_lines
from murmur.engine.words import Word


def people(*centres, each=20, spread=0.3, seed=1):
    r = np.random.default_rng(seed)
    base = r.normal(size=(max(centres) + 1, 256))
    base /= np.linalg.norm(base, axis=1, keepdims=True)
    x = np.concatenate([base[c] + r.normal(size=(each, 256)) * spread / 16 for c in centres])
    return x / np.linalg.norm(x, axis=1, keepdims=True)


def test_two_voices_are_told_apart_without_knowing_how_many():
    label = group(people(0, 1, 0), np.full(60, 2.0))
    assert label.tolist() == [1] * 20 + [2] * 20 + [1] * 20


def test_asking_for_a_number_of_speakers_gives_that_number():
    assert set(group(people(0, 1, 2, 3), np.full(80, 2.0), 2)) == {1, 2}


def test_a_cough_does_not_become_a_speaker():
    x = np.concatenate([people(0, 1, each=50), people(5, each=1, seed=9)])
    assert set(group(x, np.full(101, 2.0))) == {1, 2}


def test_one_window():
    assert group(people(0, each=1), [2.0]).tolist() == [1]


def said(text, start=0.0):
    return [Word(w, start + i * 0.5, start + i * 0.5 + 0.4) for i, w in enumerate(text.split())]


def lines(text, turns):
    return [(x["speaker"], x["text"]) for x in label_lines(said(text), turns)]


def test_change_of_speaker_placed_two_words_late_does_not_split_a_sentence():
    assert lines("and then we load it. Yeah we can do that now.", [(0, 1.9, 1), (1.9, 6, 2)]) == [(1, "and then we load it."), (2, "Yeah we can do that now.")]


def test_real_interruption_inside_a_sentence_is_split():
    got = lines("so what I mean by that is no wait that is wrong", [(0, 3, 1), (3, 6, 2)])
    assert got == [(1, "so what I mean by that"), (2, "is no wait that is wrong")]


def test_words_outside_every_turn_go_to_the_nearest_speaker():
    assert lines("Yes.", [(5, 6, 1), (20, 22, 2)]) == [(1, "Yes.")]
