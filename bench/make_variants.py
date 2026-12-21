"""Make test copies of Murmur that differ from the current version in one way each.
Usage: python3 bench/make_variants.py <base_site_dir> <variants_dir>
Each variant gets its own worker.js; lib/ and models/ are shared links."""
import os, sys

base, root = sys.argv[1], sys.argv[2]
src = open('worker.js').read()
OLD_MODEL = "  distil: { id: 'onnx-community/distil-small.en', dtype: { encoder_model: 'q4', decoder_model_merged: 'q8' }, gpu: true },"
OLD_SHARDS = 'const SHARDS = {'
assert src.count(OLD_MODEL) == 1 and src.count(OLD_SHARDS) == 1

def model(repo, enc, dec, shards):
    return [(OLD_MODEL, f"  distil: {{ id: '{repo}', dtype: {{ encoder_model: '{enc}', decoder_model_merged: '{dec}' }}, gpu: true }},"),
            (OLD_SHARDS, OLD_SHARDS + shards)]

VARIANTS = {
    'current': [],
    # course terms also given to the model as a prompt (today only multilingual models get them)
    'terms_prompt': [("const vocabIds = english ? [] : enc(opts.vocab).slice(0, 110);", "const vocabIds = enc(opts.vocab).slice(0, 110);")],
    # 8-bit encoder instead of 4-bit, same model (+26 MB download)
    'enc8': model('onnx-community/distil-small.en', 'q8', 'q8', '"onnx-community/distil-small.en/onnx/encoder_model_quantized.onnx": "p20", '),
    # Whisper large-v3-turbo (~760 MB download)
    'turbo': model('onnx-community/whisper-large-v3-turbo', 'q4', 'q4',
                   '"onnx-community/whisper-large-v3-turbo/onnx/encoder_model_q4.onnx": "p91", "onnx-community/whisper-large-v3-turbo/onnx/decoder_model_merged_q4.onnx": "p71", '),
    # Distil-Whisper large-v3.5, English (~725 MB download)
    'distil_large': model('onnx-community/distil-large-v3.5-ONNX', 'q4', 'q4',
                          '"onnx-community/distil-large-v3.5-ONNX/onnx/encoder_model_q4.onnx": "p91", "onnx-community/distil-large-v3.5-ONNX/onnx/decoder_model_merged_q4.onnx": "p64", '),
}
for name, edits in VARIANTS.items():
    d = os.path.join(root, name); os.makedirs(d, exist_ok=True)
    w = src
    for old, new in edits:
        assert w.count(old) == 1, (name, old[:50]); w = w.replace(old, new)
    open(os.path.join(d, 'worker.js'), 'w').write(w)
    for f in ('app.js', 'index.html'):
        open(os.path.join(d, f), 'w').write(open(f).read())
    for l in ('lib', 'models'):
        p = os.path.join(d, l)
        if not os.path.islink(p): os.symlink(os.path.join(base, l), p)
    print('variant', name)
