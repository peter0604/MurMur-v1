"""One recording from start to finish."""
import copy
from pathlib import Path

import numpy as np
import onnxruntime as ort

from .. import paths
from . import audio, models, speech, voices
from .recognizer import Parakeet, session_options
from .terms import Fixer
from .words import LONG_PAUSE, sentences


class Engine:
    """Keeps the models in memory between recordings. Use from one thread."""

    def __init__(self, folder=None):
        self.folder = Path(folder) if folder else paths.models()
        self._loaded = {}

    def try_out(self):
        """Run every model on two seconds of quiet noise."""
        noise = (np.random.default_rng(0).normal(size=2 * audio.SR) * 100).astype(np.int16)
        speech.find_speech(noise, self._model(models.SEGMENTATION))
        voices.fingerprint(audio.clip(noise, 0, len(noise)), self._model(models.VOICE))
        self._model(models.PARAKEET).words(audio.clip(noise, 0, len(noise)))

    def release(self):
        """Free the memory; the models load again when needed."""
        self._loaded = {}

    def _model(self, name):
        if name not in self._loaded:
            if name == models.PARAKEET:
                self._loaded[name] = Parakeet(self.folder / name)
            else:
                self._loaded[name] = ort.InferenceSession(str(self.folder / name / "model.onnx"), session_options(), providers=["CPUExecutionProvider"])
        return self._loaded[name]

    def transcribe(self, path, *, restore=False, speakers=None, terms="", resume=None, progress=None, partial=None, check=None):
        """Returns {segments, duration, voices, note}.

        speakers: None (off), "auto" or a number. resume: {"at": seconds, "segments": [...]} from an earlier partial().
        progress(stage, 0..1) and partial(segments, at, 0..1) report back; check() may block (pause) or raise (cancel).
        """
        progress = progress or (lambda stage, f: None)
        partial = partial or (lambda segments, at, f: None)
        check = check or (lambda: None)

        def stage(name):
            check()
            progress(name, 0.0)
            return lambda f: progress(name, f)

        if models.missing(self.folder):
            models.download(self.folder, stage("Downloading the speech model (first time only)"), check)
        samples = audio.load(path, restore, stage("Preparing audio"), check)
        duration = len(samples) / audio.SR
        spoken = speech.find_speech(samples, self._model(models.SEGMENTATION), stage("Finding speech"), check)
        if not spoken:
            return {"segments": [], "duration": duration, "voices": {}, "note": "No speech found in this file."}
        turns, prints = None, {}
        if speakers:
            turns, prints = voices.find_speakers(samples, spoken, self._model(models.VOICE), speakers, stage("Recognizing voices"), check)

        def lines(words):
            return voices.label_lines(words, turns) if turns else sentences(words)

        def fixed(fixer, new):
            return [{**line, "text": fixer(line["text"])} for line in new]

        stage("Loading the speech model")
        model = self._model(models.PARAKEET)
        done, at = (list(resume["segments"]), resume["at"]) if resume else ([], 0.0)
        fixer = Fixer(terms, [line["text"] for line in done])
        windows = speech.make_windows(samples, spoken, model.LONGEST)
        progress("Transcribing", at / duration)
        open_words = []  # a sentence the last window cut off; it goes on in the next one
        for i, (s, e) in enumerate(windows):
            if resume and e / audio.SR <= at + 0.05:
                continue
            check()
            new = model.words(audio.clip(samples, s, e), s / audio.SR)
            if open_words and new and new[0].start - open_words[-1].end < LONG_PAUSE:
                words = open_words + new
            else:
                done += fixed(fixer, lines(open_words))
                words = new
            ready = lines(words)
            cut = 0
            if i + 1 < len(windows) and ready and not ready[-1]["text"].rstrip("\"')”’").endswith((".", "?", "!")):
                cut = len(ready.pop()["text"].split())
            open_words = words[len(words) - cut :]
            done += fixed(fixer, ready)
            partial(done + fixed(copy.deepcopy(fixer), lines(open_words)), e / audio.SR, (i + 1) / len(windows))
        done += fixed(fixer, lines(open_words))
        return {"segments": done, "duration": duration, "voices": prints, "note": "" if done else "No words were recognised in this file."}
