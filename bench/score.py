"""Score Murmur runs against answer-key transcripts.
Usage: python3 bench/score.py <refs_dir> <run.json>... [--terms "Morgenthau, Knesset = כנסת"] [--skip clipA_7min=56-150 ...]
Answer key per file: <name>.fixed.txt (corrected by hand, lines "[m:ss] text", # = comment) when present,
else <name>.ref.json (big-model draft). --skip leaves a time range (seconds) out of both sides.
WER = word error rate (lower is better), after the standard Whisper text normalizer
(lower case, no punctuation, numbers and spellings unified), so only real word mistakes count."""
import json, os, re, sys
import jiwer
from whisper_normalizer.english import EnglishTextNormalizer

norm = EnglishTextNormalizer()
args = sys.argv[1:]
def take(flag):
    out = []
    while flag in args:
        i = args.index(flag); out.append(args[i + 1]); del args[i:i + 2]
    return out
terms = []
for raw in take('--terms'):
    for t in re.split(r'[,;\n]+', raw):
        latin = [p.strip() for p in t.split('=') if p.strip() and not re.search(r'[\u0590-\u05ff]', p)]
        if latin: terms.append(latin[0])
skips = {}
for s in take('--skip'):
    name, rng = s.split('='); a, b = rng.split('-'); skips.setdefault(name, []).append((float(a), float(b)))
refs_dir, runs = args[0], args[1:]

def kept(name, t): return not any(a <= t < b for a, b in skips.get(name, []))

def key(name):
    p = os.path.join(refs_dir, name + '.fixed.txt')
    if os.path.exists(p):
        out = []
        for line in open(p, encoding='utf-8'):
            line = line.strip()
            if not line or line.startswith('#'): continue
            m = re.match(r'\[(\d+):(\d\d)\]\s*(.*)', line)
            t, text = (int(m[1]) * 60 + int(m[2]), m[3]) if m else (None, line)
            if t is None or kept(name, t): out.append(text)
        return ' '.join(out), 'corrected'
    p = os.path.join(refs_dir, name + '.ref.json')
    if os.path.exists(p):
        return ' '.join(r['text'] for r in json.load(open(p)) if kept(name, r['start'])), 'big-model draft'
    return None, None

def count(text, term):  # whole word or phrase, case-insensitive
    return len(re.findall(r'(?<![\w])' + re.escape(term.lower()) + r'(?![\w])', text.lower()))

rows = []
for run in runs:
    d = json.load(open(run)); label = os.path.splitext(os.path.basename(run))[0]
    tot_err = tot_words = 0; t_ref = t_hit = 0; per = []
    for f in d['files']:
        ref, kind = key(f['name'])
        if ref is None: continue
        hyp = ' '.join(s['text'] for s in f['segments'] if kept(f['name'], s['start']))
        r, h = norm(ref), norm(hyp)
        o = jiwer.process_words(r, h)
        n = len(r.split()); err = o.substitutions + o.deletions + o.insertions
        tot_err += err; tot_words += n
        per.append(f"{f['name']} {100 * err / n:.1f}% ({kind})")
        for t in terms:
            c = count(ref, t); t_ref += c; t_hit += min(c, count(hyp, t))
    rows.append((label, 100 * tot_err / max(1, tot_words), tot_words, d.get('secs', 0), per,
                 f"{t_hit}/{t_ref}" if t_ref else '-'))

print(f"{'run':<24} {'WER':>6} {'words':>6} {'time':>7}  terms   per file")
for label, wer, n, secs, per, th in sorted(rows, key=lambda r: r[1]):
    print(f"{label:<24} {wer:5.1f}% {n:6d} {secs / 60:6.1f}m  {th:<7} {' | '.join(per)}")
