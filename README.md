# MurMur-v1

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
