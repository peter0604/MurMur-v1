"""Compare Murmur's speaker labels with a reference list of speaker turns.
Usage: python3 bench/speakers.py <turns.json> <file name> <run.json>...
Agreement = share of the reference's speech time where Murmur names the same person
(each Murmur speaker is matched to the reference speaker it overlaps most, one to one)."""
import json, sys
from itertools import permutations

turns = json.load(open(sys.argv[1])); name = sys.argv[2]; STEP = 0.1
def frames(spans):
    out = {}
    for sp, a, b in spans:
        for k in range(int(a / STEP), int(b / STEP)): out[k] = sp
    return out
ref = frames([(t['speaker'], t['start'], t['end']) for t in turns])
ref_spk = sorted({t['speaker'] for t in turns})
print(f"reference: {len(ref_spk)} speakers, {len(ref) * STEP / 60:.1f} min of speech")
for run in sys.argv[3:]:
    d = json.load(open(run)); f = next((x for x in d['files'] if x['name'] == name), None)
    if not f: continue
    hyp = frames([(s['speaker'], s['start'], s['end']) for s in f['segments']])
    hyp_spk = sorted({s['speaker'] for s in f['segments']})
    if hyp_spk == [0]: print(f"{run}: speaker recognition was off"); continue
    ov = {}
    for k, r in ref.items():
        if k in hyp: ov[(hyp[k], r)] = ov.get((hyp[k], r), 0) + 1
    best = 0  # best one-to-one matching (few speakers, so try every pairing)
    small, big = (hyp_spk, ref_spk) if len(hyp_spk) <= len(ref_spk) else (ref_spk, hyp_spk)
    for perm in permutations(big, len(small)):
        pairs = zip(small, perm) if small is hyp_spk else zip(perm, small)
        best = max(best, sum(ov.get(p, 0) for p in pairs))
    changes = sum(1 for a, b in zip(f['segments'], f['segments'][1:]) if a['speaker'] != b['speaker'])
    print(f"{run}: {len(hyp_spk)} speakers found, agreement {100 * best / len(ref):.0f}% of speech time, {changes} speaker changes (reference {len(turns) - 1})")
