"""Draft answer-key transcripts with Whisper large-v3 (slow, much bigger than Murmur's model).
Usage: python3 bench/reference.py <out_dir> <audio files...>
Writes <name>.ref.txt (plain text) and <name>.ref.json (segments with times) per file."""
import json, os, subprocess, sys, time
import numpy as np
from faster_whisper import WhisperModel

out_dir, files = sys.argv[1], sys.argv[2:]
os.makedirs(out_dir, exist_ok=True)
model = WhisperModel("large-v3", device="cpu", compute_type="int8", cpu_threads=os.cpu_count())
for path in files:
    name = os.path.splitext(os.path.basename(path))[0]
    t0 = time.time()
    # decode with ffmpeg: 16 kHz mono float, what Whisper expects
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-ac", "1", "-ar", "16000", "-"],
                         check=True, capture_output=True).stdout
    audio = np.frombuffer(pcm, dtype=np.float32)
    segs, info = model.transcribe(audio, language="en", beam_size=5, vad_filter=True,
                                  condition_on_previous_text=True)
    rows = [{"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()} for s in segs]
    json.dump(rows, open(os.path.join(out_dir, name + ".ref.json"), "w"), indent=1)
    open(os.path.join(out_dir, name + ".ref.txt"), "w").write("\n".join(r["text"] for r in rows) + "\n")
    print(f"{name}: {info.duration/60:.1f} min audio, {len(rows)} segments, took {(time.time()-t0)/60:.1f} min", flush=True)
