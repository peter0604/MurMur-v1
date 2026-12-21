"""Download Whisper ONNX models from Hugging Face and store them the way Murmur's worker reads them:
base64 text in 6 MB pieces (<file>.p.<i>.txt) plus the small config files as they are.
Usage: python3 bench/fetch_models.py <site_models_dir> <repo> <onnx file>...
Prints the SHARDS entries to add to a worker variant."""
import base64, os, subprocess, sys

dst, repo, onnx_files = sys.argv[1], sys.argv[2], sys.argv[3:]
base = f"https://huggingface.co/{repo}/resolve/main/"
out = os.path.join(dst, repo)
os.makedirs(os.path.join(out, 'onnx'), exist_ok=True)

def get(rel, path):
    if not os.path.exists(path):
        subprocess.run(['curl', '-sfL', '--retry', '3', '-o', path, base + rel], check=True)
    return path

for cfg in ['config.json', 'generation_config.json', 'preprocessor_config.json', 'tokenizer.json', 'tokenizer_config.json']:
    get(cfg, os.path.join(out, cfg))
for f in onnx_files:
    raw = get('onnx/' + f, os.path.join(out, 'onnx', f + '.raw'))
    b = base64.b64encode(open(raw, 'rb').read()); n = 0
    for i in range(0, len(b), 6291456):
        open(os.path.join(out, 'onnx', f'{f}.p.{n}.txt'), 'wb').write(b[i:i + 6291456]); n += 1
    os.remove(raw)
    print(f'"{repo}/onnx/{f}": "p{n}",')
