# Murmur in Python, for the Mac

**Why.** The browser version is stuck with a small speech model (256 MB limit of its host), depends on a tab staying open, and
keeps files in browser storage. On the Mac itself a better model fits, work goes on without the page, and files are normal files.

**Who.** One student, one Mac, English lectures. New to coding: must install with one pasted line and start with an icon.

## What it does
- Same page as the browser version: folders (courses), search, synced player, editing, speakers with remembered names,
  course terms, exam hints, merge, exports (PDF, DOCX, TXT, SRT, VTT, CSV). Works offline after the install.
- **Not in it, on purpose:** summaries, translation, live recording, sync between devices, other languages.
- The browser version stays in this repository, unchanged, as a backup.

## Approaches
| | For | Against |
|---|---|---|
| **Local program + page in the browser (chosen)** | keeps the page the user knows; small; testable without a Mac | opens in a browser tab, not its own window |
| Native window (Qt, SwiftUI) | feels like a Mac app | the whole interface again; signing and notarising |
| Command line only | least work | no player, no editing |

| Speech model | Mistakes per 100 words: Cox (3 min) | Flake (6 min) | Kahneman (18 min) |
|---|---|---|---|
| distil-whisper small (what the browser version uses, here in another engine) | 19.3 | 10.3 | not tried |
| Whisper large-v3-turbo | 7.0 | 3.0 | not tried |
| TurboScribe, for comparison | 4.8 | not tried | not tried |
| **Parakeet TDT 0.6B v2, 8-bit (chosen)** | **4.4** | **2.6** | **2.3** |

Public TED talks against their human transcripts: enough to choose, not a promise for a noisy classroom. Parakeet is also several
times faster than Whisper turbo here, and runs on plain ONNX Runtime with the same code on Apple-chip Macs, Intel Macs and Linux.
A 91-minute recording took under 6 minutes on 4 cloud cores, with at most 1.9 GB of memory.

## Rules
- Listens on 127.0.0.1 only; other websites open in the browser are refused (`OnlyThisPage`).
- Files: `~/Murmur/Data/<id>/` (recording, lines, details) and `~/Murmur/Transcripts/<course>/<name>.txt` (readable copy).
  Not in Documents: that asks for permission and may sync to iCloud. Every write is all-or-nothing.
- One Murmur at a time per library (`claim` in `__main__.py`): two would overwrite each other's files.
- One recording at a time; pause, resume, and going on after a restart from the last saved minute.
- Versions of every library (`uv.lock`) and model (checksum in `engine/models.py`) are fixed.
- macOS 14 or newer on Apple chips, 13 or newer on Intel (the libraries' own limits).

## Map
| | |
|---|---|
| `murmur/engine/` | audio in, lines out: `audio`, `speech` (where someone talks), `voices` (who), `recognizer` (what), `words` (sentences), `terms` (course terms), `models` (download), `pipeline` (all together) |
| `murmur/library.py`, `voicebook.py`, `jobs.py` | files on disk; remembered voices; the queue |
| `murmur/server.py`, `web/` | what the page asks; the page |
| `install.sh`, `mac/` | installer and icon |
| `tests/` | `pytest`; `page.js` clicks through the page; `mac.sh` installs on a real Mac (GitHub runs it) |
