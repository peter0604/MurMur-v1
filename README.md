# Murmur

Lecture recordings to text, on your own Mac. Nothing is uploaded.

## Install (or update)
Open **Terminal** (Cmd+Space, type Terminal, Enter), paste this line, press Enter:

```bash
curl -fsSL https://raw.githubusercontent.com/peter0604/murmur-v1/main/install.sh | bash
```

It needs about 5 minutes, 3 GB of free space and no password. macOS 14 or newer (13 on Intel Macs).
Afterwards: Cmd+Space, type **Murmur**, Enter. Running the same line again updates it and keeps your files.

- **Your files:** the `Murmur` folder in your home folder. `Transcripts` has a text file per lecture; `Data` has the recordings.
- **Remove it:** delete Murmur from Applications and the folder `~/Library/Application Support/Murmur`. Your files stay in `~/Murmur`.
- **Something wrong?** The log is `~/Library/Application Support/Murmur/murmur.log`.

## Working on it
```bash
uv run pytest            # everything; page tests need Node with Playwright
uv run python -m murmur  # start it from here
```
Design, choices and a map of the code: [docs/superpowers/specs](docs/superpowers/specs/2026-12-21-murmur-python-mac-design.md).

Models, downloaded by the installer: [Parakeet TDT 0.6B v2](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v2) by NVIDIA
(CC BY 4.0, [ONNX version](https://huggingface.co/istupakov/parakeet-tdt-0.6b-v2-onnx)),
[pyannote segmentation 3.0](https://huggingface.co/pyannote/segmentation-3.0) (MIT),
[WeSpeaker ResNet34-LM](https://huggingface.co/Wespeaker/wespeaker-voxceleb-resnet34-LM) (CC BY 4.0).

---

# The browser version (backup)

Working copy and test bench for **Murmur Transcribe**, an in-browser lecture transcription app.

Murmur is an in-browser lecture transcription app published as a claude.ai artifact
(slug `58d03b5d-6e07-4ecd-88b0-49976fb57a58`). **The artifact is the source of truth**: this repository holds
its three code files (`index.html`, `app.js`, `worker.js`) plus the tests and benchmark tools used to change them.
The model and engine files (`lib/`, `models/`) are not here; they stay in the artifact.

## History
| Commit | What |
|---|---|
| Original live version | as found on 2026-12-21 |
| Phase 1 | save failures reported, persistent storage + space meter, old model cache cleaned, dead language/mode code removed, quieter exam hints, edits protected, too-long transcripts flagged |
| Phase 2 (live) | speech dropped at chunk edges transcribed and joined in, loops trimmed, repeatable retries |

## Findings worth knowing before the next change
- **An artifact version holds at most 256 MiB.** Murmur uses about 243 MB, almost all model files (stored as base64 text pieces).
- 8-bit encoder (`encoder_model_quantized`) tested about 20% fewer mistakes than the 4-bit one, but does not fit.
- Whisper large-v3-turbo roughly halved mistakes again (about 1 GB of model files), so it needs another place to live
  (untested idea: the artifact `assets` storage, 20 MiB per file).
- Carrying text from one chunk into the next made results much worse (keep `noPrev` off).
- Course terms are only used to fix spellings after transcription; feeding them to the model as a prompt is untested.

## Rebuilding the test site
1. Make a folder `site/` with `index.html`, `app.js`, `worker.js` from here.
2. `site/lib/`: `transformers.min.js` from the artifact (read_file), and `ort-wasm-simd-threaded.jsep.{mjs,wasm}` from
   `npm pack onnxruntime-web@1.22.0-dev.20250409-89f8206ba4` (`package/dist/`); checksums match the artifact's.
3. `site/models/`: `python3 bench/fetch_models.py site/models onnx-community/distil-small.en encoder_model_q4.onnx decoder_model_merged_quantized.onnx`,
   then `... onnx-community/pyannote-segmentation-3.0 --single model.onnx` and
   `... onnx-community/wespeaker-voxceleb-resnet34-LM --single model_quantized.onnx model_fp16.onnx`.

## Tests
- `node test/hints.test.js`, `node test/join.test.js`: no browser needed.
- `node test/ui.test.js site <audio file>`: interface checks in headless Chromium (no models needed).
- `node test/e2e.js site out.json [--speakers] [--job='{"debug":true}'] <audio...>`: real transcription.
- `bench/`: `reference.py` (big-model answer keys), `score.py` (word error rate), `speakers.py`,
  `make_variants.py` (copies of Murmur that differ in one way). Recordings and transcripts are not in this repository.
