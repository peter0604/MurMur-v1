// Murmur transcription worker. Everything runs on the device:
//   pyannote segmentation    -> where speech is, and where the speaker changes
//   WeSpeaker ResNet34       -> a voice fingerprint per turn, clustered into speakers
//   Distil-Whisper Small (en) -> text; course terms fix spellings afterwards (see makeFixer).
//   Carrying text between windows is off unless a test sends noPrev: false.
import {
  env, AutoTokenizer, AutoProcessor, WhisperForConditionalGeneration,
  AutoModelForAudioFrameClassification, AutoModel, LogitsProcessor, LogitsProcessorList,
} from './lib/transformers.min.js';

// Course terms: after transcribing, a word or phrase that sounds like one of the terms gets the term's spelling.
// Terms can be Latin ("Morgenthau"), a pair ("Knesset = כנסת": spelled Knesset, Hebrew added after its first mention),
// or Hebrew alone ("הסתדרות": matched by its consonants, Hebrew added after the first mention).
const deaccent = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '');
const HEB = /[א-ת]/;
function phon(s) {
  s = deaccent(s).toLowerCase().replace(/[^a-z]/g, '');
  s = s.replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k').replace(/q/g, 'k').replace(/x/g, 'ks').replace(/z/g, 's')
       .replace(/th/g, 't').replace(/sch/g, 'sk').replace(/([bdfgkmnprstvl])h/g, '$1').replace(/w/g, 'v').replace(/y/g, 'i')
       .replace(/oo|ou/g, 'u').replace(/ee|ea|ie/g, 'i').replace(/ai|ei|ay|ey/g, 'e').replace(/(.)\1+/g, '$1');
  return s;
}
// consonant outline shared by Hebrew script and its Latin spelling (vowels, aleph, ayin, he and vowel-vav/yod dropped)
const HMAP = { 'ב': 'B', 'ג': 'G', 'ד': 'D', 'ז': 'S', 'ח': 'K', 'ט': 'T', 'כ': 'K', 'ך': 'K', 'ל': 'L', 'מ': 'M', 'ם': 'M', 'נ': 'N', 'ן': 'N', 'ס': 'S', 'פ': 'P', 'ף': 'P', 'צ': 'S', 'ץ': 'S', 'ק': 'K', 'ר': 'R', 'ש': 'S', 'ת': 'T' };
const hebSkel = (h) => [...h.replace(/[֑-ׇ]/g, '')].map(c => HMAP[c] || '').join('').replace(/(.)\1+/g, '$1');
const latSkel = (s) => deaccent(s).toLowerCase().replace(/[^a-z]/g, '').replace(/sh/g, 's').replace(/ch|kh/g, 'k').replace(/ph|f/g, 'p').replace(/[vw]/g, 'b')
  .replace(/[cqx]/g, 'k').replace(/tz|ts|z/g, 's').replace(/th/g, 't').replace(/[aeiouyh]/g, '').toUpperCase().replace(/(.)\1+/g, '$1');
function lev(a, b) {
  const m = a.length, n = b.length; if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[n];
}
function parseTerm(raw) {
  const parts = raw.split('=').map(x => x.trim()).filter(Boolean);
  const heb = parts.find(p => HEB.test(p)) || null, lat = parts.find(p => !HEB.test(p)) || null;
  if (lat) return { t: lat, heb, words: lat.split(/\s+/).length, key: phon(lat), plain: deaccent(lat).toLowerCase().replace(/[^a-z]/g, '') };
  if (heb) return { t: null, heb, words: heb.split(/\s+/).length, skel: hebSkel(heb) };
  return null;
}
function makeFixer(terms, isCommon) {
  const T = terms.map(parseTerm).filter(x => x && (x.t ? x.key.length >= 3 : x.skel.length >= 3));
  const noted = new Set(); // Hebrew is shown once, after a term's first mention
  return (text) => {
    const tokens = text.split(/(\s+)/);
    const words = []; tokens.forEach((tk, i) => { if (!/^\s+$/.test(tk) && tk) words.push(i); });
    const used = new Set();
    const put = (term, idx, lead, tail, spelled) => {
      const poss = tail.match(/^(?:'s|’s)?/)[0], rest = tail.slice(poss.length);
      const note = term.heb && !noted.has(term) ? (noted.add(term), ' (' + term.heb + ')') : '';
      tokens[idx[0]] = lead + spelled + poss + note + rest; for (const i of idx.slice(1)) tokens[i] = ''; idx.forEach(i => used.add(i));
    };
    for (const term of T) {
      const sizes = term.t ? [term.words, term.words + 1, term.words - 1] : [term.words];
      for (const m of sizes.filter(x => x >= 1)) {
        for (let w = 0; w + m <= words.length; w++) {
          const idx = words.slice(w, w + m); if (idx.some(i => used.has(i))) continue;
          const raw = idx.map(i => tokens[i]).join(' ');
          const lead = raw.match(/^[^\p{L}]*/u)[0], tail = raw.match(/((?:'s|’s)?[^\p{L}]*)$/u)[0];
          const core = raw.slice(lead.length, raw.length - tail.length);
          const plain = deaccent(core).toLowerCase().replace(/[^a-z]/g, '');
          if (!plain) continue;
          if (!term.t) { // Hebrew alone: same consonant outline, and not an everyday English word
            if (m === 1 && isCommon(core)) continue;
            const s = latSkel(core), ok = term.skel.length >= 4 ? lev(s, term.skel) <= 1 && Math.abs(s.length - term.skel.length) <= 1 : s === term.skel;
            if (ok) put(term, idx, lead, tail, core);
            continue;
          }
          if (plain === term.plain) { // already spelled right: fix capitals for names, keep these words out of other matches
            const fixCase = core !== term.t && term.t[0] === term.t[0].toUpperCase() && !(m === 1 && isCommon(core));
            if (fixCase || term.heb) put(term, idx, lead, tail, fixCase ? term.t : core); else idx.forEach(i => used.add(i));
            continue;
          }
          if (m === 1 && isCommon(core)) continue; // an everyday word stays as it is ("marks" never becomes "Marx")
          const k = phon(core), d = lev(k, term.key), sim = 1 - d / Math.max(k.length, term.key.length);
          const need = term.key.length >= 8 ? 0.78 : term.key.length >= 5 ? 0.84 : 1.01;
          if (sim >= need && Math.abs(plain.length - term.plain.length) <= Math.max(2, term.plain.length * 0.35)) put(term, idx, lead, tail, term.t);
        }
      }
    }
    return tokens.join('').replace(/ {2,}/g, ' ').trim();
  };
}

// OpenAI's reference decoder never lets timestamps go backwards; this library leaves that rule out.
class MonotonicTimestamps extends LogitsProcessor {
  constructor(tsBegin, begin) { super(); this.tsBegin = tsBegin; this.begin = begin; }
  _call(input_ids, logits) {
    for (let i = 0; i < input_ids.length; i++) {
      const seq = input_ids[i], n = seq.length;
      let last = -1; for (let j = n - 1; j >= this.begin; j--) { const t = Number(seq[j]); if (t >= this.tsBegin) { last = t; break; } }
      if (last < 0) continue;
      const lastTs = Number(seq[n - 1]) >= this.tsBegin, prevTs = n - 2 >= this.begin && Number(seq[n - 2]) >= this.tsBegin;
      const floor = lastTs && !prevTs ? last : last + 1; // a new segment may start where the last ended, never earlier
      logits[i].data.subarray(this.tsBegin, Math.min(floor, logits[i].data.length)).fill(-Infinity);
    }
    return logits;
  }
}

const BASE = new URL('./', self.location.href).href;
const VER = new URL(self.location.href).searchParams.get('v') || 'dev';
// If this worker can't download a file, ask the page to download it instead (some app views block downloads from workers)
const viaPage = (() => {
  let n = 0; const wait = new Map();
  self.addEventListener('message', (e) => { const d = e.data; if (d && d.type === 'fetched' && wait.has(d.req)) { wait.get(d.req)(d); wait.delete(d.req); } });
  return (url) => new Promise((res, rej) => {
    const req = ++n; const t = setTimeout(() => { wait.delete(req); rej(new Error('page download timed out')); }, 120000);
    wait.set(req, (d) => { clearTimeout(t); d.error ? rej(new Error(d.error)) : res(d); });
    self.postMessage({ type: 'fetch', req, url });
  });
})();
const post = (m) => self.postMessage(m);
const _fetch = self.fetch.bind(self);
self.fetch = async (u, o) => { try { return await _fetch(u, o); } catch (e) { throw new Error((e && e.message || 'Failed to fetch') + ': ' + String(u && u.url || u).split('?')[0].split('/').slice(-2).join('/') + ' (version ' + VER + ')'); } };
const SR = 16000;

// ---------- model files: base64 text shards, cached in IndexedDB after the first download ----------
const SHARDS = {"onnx-community/pyannote-segmentation-3.0/onnx/model.onnx": 1, "onnx-community/wespeaker-voxceleb-resnet34-LM/onnx/model_quantized.onnx": 1, "onnx-community/wespeaker-voxceleb-resnet34-LM/onnx/model_fp16.onnx": 1, "onnx-community/distil-small.en/onnx/decoder_model_merged_quantized.onnx": "p17", "onnx-community/distil-small.en/onnx/encoder_model_q4.onnx": "p15"};
const CACHE_VER = 'v2';
const cacheDB = new Promise((res) => {
  try {
    const r = indexedDB.open('murmur-models', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('f');
    r.onsuccess = () => res(r.result); r.onerror = () => res(null);
  } catch { res(null); }
});
async function cacheGet(k) { const db = await cacheDB; if (!db) return null; return new Promise(r => { try { const q = db.transaction('f').objectStore('f').get(CACHE_VER + k); q.onsuccess = () => r(q.result || null); q.onerror = () => r(null); } catch { r(null); } }); }
async function cachePut(k, v) { const db = await cacheDB; if (!db) return; try { db.transaction('f', 'readwrite').objectStore('f').put(v, CACHE_VER + k); } catch {} }
// Model files from earlier versions (Cheetah/Dolphin/Whale, older cache formats) are never used again:
// delete everything in the cache that the current models don't need. Returns the bytes freed.
async function cleanOldModels() {
  let freed = 0;
  const dirs = new Set(Object.keys(SHARDS).map(k => k.split('/').slice(0, 2).join('/')));
  const keep = (k) => typeof k === 'string' && k.startsWith(CACHE_VER) && (
    Object.prototype.hasOwnProperty.call(SHARDS, k.slice(CACHE_VER.length)) ||
    (k.startsWith(CACHE_VER + 'cfg:') && dirs.has(k.slice((CACHE_VER + 'cfg:').length).split('/').slice(0, 2).join('/'))));
  const db = await cacheDB;
  if (db) await new Promise((res) => {
    try {
      const t = db.transaction('f', 'readwrite'), q = t.objectStore('f').openCursor();
      q.onsuccess = () => { const c = q.result; if (!c) return; if (!keep(c.key)) { freed += (c.value && c.value.size) || 0; c.delete(); } c.continue(); };
      t.oncomplete = t.onerror = t.onabort = () => res();
    } catch { res(); }
  });
  return freed;
}
function b64(str) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(str);
  const bin = atob(str), out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
let pageFetch = false;
async function getWithRetry(url, onChunk) { // one file at a time, 4 tries: big parallel downloads can drop on some connections
  let last;
  for (let a = 0; a < 4; a++) {
    try {
      if (a >= 2 || pageFetch) { // two failed tries here: let the page fetch it (and keep doing so)
        const d = await viaPage(url); if (d.status >= 400 && d.status < 500) { const e = new Error('HTTP ' + d.status); e.final = true; throw e; }
        if (d.status >= 400) throw new Error('HTTP ' + d.status);
        pageFetch = true; const u8 = new Uint8Array(d.buf); if (onChunk) onChunk(u8.length); return u8;
      }
      const r = await fetch(url, { cache: a ? 'reload' : 'default' });
      if (r.status >= 400 && r.status < 500) { const e = new Error('HTTP ' + r.status); e.final = true; throw e; } // missing: no point retrying
      if (!r.ok) throw new Error('HTTP ' + r.status);
      if (!onChunk) return new Uint8Array(await r.arrayBuffer());
      const reader = r.body.getReader(), parts = []; let got = 0;
      for (;;) { const { done, value } = await reader.read(); if (done) break; parts.push(value); got += value.length; onChunk(value.length); }
      return new Uint8Array(await new Blob(parts).arrayBuffer());
    } catch (e) { if (e.final) throw e; last = e; await sleep(1000 * (a + 1) * (a + 1)); }
  }
  throw new Error('could not download ' + url.split('/').pop() + ' (' + (last && last.message || last) + ', version ' + VER + '). Check your internet and press Transcribe again');
}
async function fetchPath(key) {
  const rel = key.replace(BASE + 'models/', '').replace(/^\.?\/?models\//, '');
  const spec = SHARDS[rel];
  if (!spec) { // small settings files: kept in the cache too, so a model that loaded once never needs the network again
    const hit = await cacheGet('cfg:' + rel); if (hit) return new Response(hit);
    let bytes; try { bytes = await getWithRetry(BASE + 'models/' + rel); } catch (e) { if (/HTTP 404/.test(e.message)) return undefined; throw e; }
    const blob = new Blob([bytes]); cachePut('cfg:' + rel, blob); return new Response(blob);
  }
  const name = rel.split('/')[1];
  const hit = await cacheGet(rel);
  if (hit) { post({ type: 'load', model: name, loaded: 1, total: 1, cached: true }); return new Response(hit, { headers: { 'content-length': String(hit.size) } }); }
  const small = typeof spec === 'string', n = small ? +spec.slice(1) : spec; // "p17" = 17 pieces of 6 MB
  const urls = [...Array(n)].map((_, i) => BASE + 'models/' + rel + (small ? '.p.' : '.b64.') + i + '.txt');
  const total = n * (small ? 6291456 : 25165824); let loaded = 0; const bytes = [];
  for (const u of urls) {
    await gate();
    const raw = await getWithRetry(u, (k) => { loaded += k; post({ type: 'load', model: name, loaded: Math.min(loaded, total), total }); });
    bytes.push(b64(new TextDecoder().decode(raw).trim()));
  }
  const blob = new Blob(bytes);
  cachePut(rel, blob);
  return new Response(blob, { headers: { 'content-length': String(blob.size) } });
}
env.allowRemoteModels = false;
env.allowLocalModels = true;
env.localModelPath = BASE + 'models/';
env.useBrowserCache = false;
env.useCustomCache = true;
env.customCache = { match: (k) => fetchPath(typeof k === 'string' ? k : k.url), put: async () => {} };
env.backends.onnx.wasm.numThreads = 1;
env.backends.onnx.wasm.wasmPaths = { mjs: BASE + 'lib/ort-wasm-simd-threaded.jsep.mjs', wasm: BASE + 'lib/ort-wasm-simd-threaded.jsep.wasm' };

// ---------- models ----------
const MODELS = { // one engine: Distil-Whisper Small (English). Older files' modes all map here.
  distil: { id: 'onnx-community/distil-small.en', dtype: { encoder_model: 'q4', decoder_model_merged: 'q8' }, gpu: true }, // the 8-bit encoder tests better but does not fit the artifact's 256 MB limit
};
let gpuOK = null;
let paused = false; // set by the page's Pause button; long loops wait here between steps
let lastYield = 0;
const gate = async () => {
  // The model runs without giving the worker a chance to read new messages, so step out briefly (at most 5 times a second) to let a Pause arrive
  if (performance.now() - lastYield > 200) { await new Promise(r => setTimeout(r, 0)); lastYield = performance.now(); }
  if (!paused) return;
  post({ type: 'held' }); while (paused) await new Promise(r => setTimeout(r, 250));
};
async function hasGPU() {
  if (gpuOK !== null) return gpuOK;
  try { gpuOK = !!(self.navigator.gpu && await self.navigator.gpu.requestAdapter()); } catch { gpuOK = false; }
  return gpuOK;
}
const loaded = {};
async function getWhisper(mode, forceCPU) {
  const key = mode + (forceCPU ? '-cpu' : '');
  if (!loaded[key]) loaded[key] = (async () => {
    const m = MODELS[mode] || MODELS.distil;
    const gpu = m.gpu && !forceCPU && await hasGPU();
    const [tokenizer, processor, model] = await Promise.all([
      AutoTokenizer.from_pretrained(m.id), AutoProcessor.from_pretrained(m.id),
      WhisperForConditionalGeneration.from_pretrained(m.id, {
        dtype: m.dtype, device: gpu ? { encoder_model: 'webgpu', decoder_model_merged: 'wasm' } : 'wasm',
      }),
    ]);
    return { tokenizer, processor, model, gpu };
  })().catch(e => { delete loaded[key]; throw e; });
  return loaded[key];
}
let segP = null, spkP = null;
const getSeg = () => segP ||= Promise.all([
  AutoProcessor.from_pretrained('onnx-community/pyannote-segmentation-3.0'),
  AutoModelForAudioFrameClassification.from_pretrained('onnx-community/pyannote-segmentation-3.0', { dtype: self.__segDtype || 'fp32', device: 'wasm' }),
]);
const getSpk = () => spkP ||= (async () => {
  const id = 'onnx-community/wespeaker-voxceleb-resnet34-LM';
  const proc = await AutoProcessor.from_pretrained(id);
  if (await hasGPU()) { // voice fingerprints are ~10x faster on the graphics chip; check it really works first
    try { const m = await AutoModel.from_pretrained(id, { dtype: 'fp16', device: 'webgpu' }); const o = await m(await proc(new Float32Array(SR).map(() => Math.random() * 0.01))); const v = (o.embeddings || Object.values(o)[0]).data; if (v.every(Number.isFinite)) return [proc, m]; } catch {}
  }
  return [proc, await AutoModel.from_pretrained(id, { dtype: 'q8', device: 'wasm' })];
})();

// ---------- 1. speech + speaker-change detection (pyannote) ----------
// pyannote segmentation is trained on 10 s windows: scan with 10 s windows every 5 s and keep each
// window's middle 5 s. A frame is speech when P(no speaker) < SPEECH_P0, which is more inclusive than
// argmax, so quiet questions from the back of the room are kept.
const SPEECH_P0 = 0.75, STEP = 0.02; // global grid: 20 ms
async function findTurns(audio, report) {
  const [proc, model] = await getSeg();
  const total = audio.length / SR, G = Math.ceil(total / STEP);
  const gSp = new Uint8Array(G), gLab = new Uint8Array(G), gCh = new Int32Array(G).fill(-1);
  for (let c = 0; c * 5 < total; c++) {
    await gate();
    const a = c * 5, b = Math.min(total, a + 10);
    const part = audio.subarray(Math.floor(a * SR), Math.floor(b * SR));
    if (part.length < SR / 4) break;
    const { logits } = await model(await proc(part));
    const [, F, K] = logits.dims, d = logits.data, fr = part.length / F / SR;
    const lo = c === 0 ? 0 : a + 2.5, hi = b >= total ? total : a + 7.5; // this window's trusted middle
    for (let g = Math.floor(lo / STEP); g < Math.min(G, Math.ceil(hi / STEP)); g++) {
      const f = Math.min(F - 1, Math.floor((g * STEP - a) / fr));
      let mx = -Infinity; for (let k = 0; k < K; k++) mx = Math.max(mx, d[f * K + k]);
      let sum = 0, bk = 1, bp = -1, p0 = 0;
      for (let k = 0; k < K; k++) { const p = Math.exp(d[f * K + k] - mx); sum += p; if (k === 0) p0 = p; else if (p > bp) { bp = p; bk = k; } }
      gSp[g] = p0 / sum < SPEECH_P0 ? 1 : 0; gLab[g] = bk; gCh[g] = c;
    }
    if (c % 6 === 0) report('Finding speech', Math.min(1, b / total));
  }
  // fill pauses under 0.3 s; a speech region is at least 0.2 s
  const gap = Math.round(0.3 / STEP);
  for (let g = 0, z = -1; g < G; g++) { if (gSp[g]) { if (z > 0 && g - z <= gap) gSp.fill(1, z, g); z = -1; } else if (z < 0) z = g; }
  const turns = []; let b = -1;
  for (let g = 0; g <= G; g++) {
    const on = g < G && gSp[g];
    if (on && b < 0) b = g;
    if (!on && b >= 0) { if (g - b >= Math.round(0.2 / STEP)) turns.push({ start: b * STEP, end: g * STEP }); b = -1; }
  }
  return turns;
}

// ---------- 2. voice fingerprints + clustering ----------
async function embedClip(audio, s, e) {
  const [proc, model] = await getSpk();
  const out = await model(await proc(audio.subarray(Math.floor(s * SR), Math.floor(e * SR))));
  const v = (out.embeddings || out.last_hidden_state || Object.values(out)[0]).data;
  let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1;
  const r = new Float32Array(v.length); for (let i = 0; i < v.length; i++) r[i] = v[i] / n;
  return r;
}
const dot = (a, b) => { let x = 0; for (let i = 0; i < a.length; i++) x += a[i] * b[i]; return x; };
// average-linkage agglomerative clustering on a precomputed cosine-similarity matrix (Lance-Williams update)
let AUTO_STOP = 0.32; // "detect automatically": stop merging when the closest groups are less similar than this
function cluster(vecs, weights, n) {
  const N = vecs.length; if (N === 1) return [1];
  const S = Array.from({ length: N }, (_, i) => new Float32Array(N));
  for (let i = 0; i < N; i++) for (let j = i + 1; j < N; j++) S[i][j] = S[j][i] = dot(vecs[i], vecs[j]);
  const alive = new Uint8Array(N).fill(1), size = weights.slice(), members = vecs.map((_, i) => [i]);
  let count = N;
  while (count > 1) {
    if (n !== 'auto' && count <= n) break;
    let bi = -1, bj = -1, best = -Infinity;
    for (let i = 0; i < N; i++) if (alive[i]) { const Si = S[i]; for (let j = i + 1; j < N; j++) if (alive[j] && Si[j] > best) { best = Si[j]; bi = i; bj = j; } }
    if (n === 'auto' && best < AUTO_STOP) break;
    const wa = size[bi], wb = size[bj];
    for (let k = 0; k < N; k++) if (alive[k] && k !== bi && k !== bj) S[bi][k] = S[k][bi] = (wa * S[bi][k] + wb * S[bj][k]) / (wa + wb);
    size[bi] = wa + wb; members[bi].push(...members[bj]); alive[bj] = 0; count--;
  }
  let groups = []; for (let i = 0; i < N; i++) if (alive[i]) groups.push({ idx: members[i], w: size[i] });
  if (n === 'auto' && groups.length > 1) { // fold groups under 3% of speech into their most similar big group
    const tot = groups.reduce((a, g) => a + g.w, 0), big = groups.filter(g => g.w >= 0.03 * tot);
    const cen = (g) => { const c = new Float32Array(vecs[0].length); for (const i of g.idx) for (let k = 0; k < c.length; k++) c[k] += vecs[i][k]; return c; };
    if (big.length) { const bc = big.map(cen); for (const g of groups) if (!big.includes(g)) { const c = cen(g); let bk = 0; bc.forEach((x, k) => { if (dot(c, x) > dot(c, bc[bk])) bk = k; }); big[bk].idx.push(...g.idx); } groups = big; }
  }
  groups.sort((a, b) => Math.min(...a.idx) - Math.min(...b.idx));
  const lab = new Array(N); groups.forEach((g, k) => g.idx.forEach(i => lab[i] = k + 1));
  return lab;
}
// Speaker diarization: a voice fingerprint for every 2 s of speech (1 s apart), grouped into voices,
// then each 0.1 s of speech gets the voice most of its covering fingerprints belong to.
const WIN = 2.0, CAP = 700, FR = 0.1; let HOP = 1.5;
async function diarize(audio, speech, n, report) {
  const total = audio.length / SR;
  const blocks = []; for (const t of speech) { const b = blocks.at(-1); if (b && t.start - b.end < 0.5) b.end = t.end; else blocks.push({ start: t.start, end: t.end }); }
  const wins = [];
  for (const b of blocks) {
    const len = b.end - b.start; if (len < 0.8) continue;
    if (len <= WIN + 0.5) { wins.push({ s: b.start, e: b.end }); continue; }
    let t = b.start; for (; t + WIN <= b.end; t += HOP) wins.push({ s: t, e: t + WIN });
    if (b.end - wins.at(-1).e > 0.4) wins.push({ s: b.end - WIN, e: b.end });
  }
  if (!wins.length) return { turns: speech.map(t => ({ ...t, speaker: 1 })), prints: {} };
  for (let i = 0; i < wins.length; i++) { await gate(); wins[i].v = await embedClip(audio, wins[i].s, wins[i].e); if (i % 10 === 0) report('Recognizing voices', (i + 1) / wins.length); }
  // cluster an evenly spread subset (keeps long lectures fast), the rest join the nearest voice
  const step = Math.max(1, wins.length / CAP), core = [];
  for (let x = 0; x < wins.length; x += step) core.push(Math.floor(x));
  const lab = cluster(core.map(i => wins[i].v), core.map(i => wins[i].e - wins[i].s), n);
  const cents = {}; core.forEach((wi, k) => { const c = cents[lab[k]] ||= new Float32Array(wins[wi].v.length); for (let j = 0; j < c.length; j++) c[j] += wins[wi].v[j]; });
  Object.values(cents).forEach(c => { let m = 0; for (const x of c) m += x * x; m = Math.sqrt(m) || 1; for (let j = 0; j < c.length; j++) c[j] /= m; });
  const coreSet = new Map(core.map((wi, k) => [wi, lab[k]]));
  wins.forEach((w, i) => { if (coreSet.has(i)) w.spk = coreSet.get(i); else { let bk = 1, bs = -2; for (const [k, c] of Object.entries(cents)) { const sc = dot(w.v, c); if (sc > bs) { bs = sc; bk = +k; } } w.spk = bk; } });
  // per-frame votes, weighted toward the middle of each window
  const NF = Math.ceil(total / FR), votes = new Map();
  for (const w of wins) {
    const mid = (w.s + w.e) / 2, half = (w.e - w.s) / 2;
    for (let f = Math.floor(w.s / FR); f < Math.min(NF, Math.ceil(w.e / FR)); f++) {
      const wt = 1 - 0.6 * Math.abs((f + 0.5) * FR - mid) / half;
      const o = votes.get(f) || {}; o[w.spk] = (o[w.spk] || 0) + wt; votes.set(f, o);
    }
  }
  const frameLab = (f) => { const o = votes.get(f); if (!o) return 0; let bk = 0, bv = -1; for (const [k, v] of Object.entries(o)) if (v > bv) { bv = v; bk = +k; } return bk; };
  // speech regions split where the voice changes; runs under 1 s merge into a neighbour
  let out = [];
  for (const t of speech) {
    const f0 = Math.floor(t.start / FR), f1 = Math.max(f0 + 1, Math.ceil(t.end / FR));
    const runs = [];
    for (let f = f0; f < f1; f++) { const l = frameLab(f); if (runs.length && runs.at(-1).l === l) runs.at(-1).f1 = f + 1; else runs.push({ l, f0: f, f1: f + 1 }); }
    for (let changed = true; changed && runs.length > 1;) {
      changed = false;
      for (let i = 0; i < runs.length; i++) {
        const r = runs[i]; if (r.l && (r.f1 - r.f0) * FR >= 1.0) continue;
        const L = runs[i - 1], R = runs[i + 1], tgt = !L ? R : !R ? L : (L.f1 - L.f0 >= R.f1 - R.f0 ? L : R);
        if (!tgt) continue;
        tgt.f0 = Math.min(tgt.f0, r.f0); tgt.f1 = Math.max(tgt.f1, r.f1); runs.splice(i, 1); changed = true; break;
      }
      for (let i = 1; i < runs.length; i++) if (runs[i].l === runs[i - 1].l) { runs[i - 1].f1 = runs[i].f1; runs.splice(i, 1); i--; changed = true; }
    }
    let st = t.start;
    runs.forEach((r, i) => {
      // cut at the quietest moment near the change
      const en = i === runs.length - 1 ? t.end : quietest(audio, Math.floor((r.f1 * FR - 0.4) * SR), Math.floor((r.f1 * FR + 0.4) * SR)) / SR;
      if (en - st > 0.05) out.push({ start: st, end: en, speaker: r.l || 0 });
      st = en;
    });
  }
  // speech too short for a fingerprint: same voice as the nearest neighbour in time
  out.forEach((t, i) => { if (t.speaker) return; let best = null, bd = Infinity; for (let j = 0; j < out.length; j++) if (out[j].speaker) { const d = Math.abs(out[j].start - t.start); if (d < bd) { bd = d; best = out[j]; } } t.speaker = best ? best.speaker : 1; });
  // number voices by first appearance
  const order = []; out.forEach(t => { if (!order.includes(t.speaker)) order.push(t.speaker); });
  out.forEach(t => t.speaker = order.indexOf(t.speaker) + 1);
  // one voiceprint per speaker: the average fingerprint of their windows (used to recognise them in later lectures)
  const prints = {};
  for (const w of wins) { const k = order.indexOf(w.spk) + 1; if (!k) continue; const c = prints[k] ||= new Float32Array(w.v.length); const wt = w.e - w.s; for (let j = 0; j < c.length; j++) c[j] += w.v[j] * wt; }
  for (const c of Object.values(prints)) { let m = 0; for (const x of c) m += x * x; m = Math.sqrt(m) || 1; for (let j = 0; j < c.length; j++) c[j] /= m; }
  return { turns: out, prints };
}

// ---------- 3. windows: only speech, never across a speaker change, <= 28 s, cut only at quiet moments ----------
function quietest(audio, from, to) {
  let best = Math.round((from + to) / 2), bestE = Infinity; const hop = SR / 20;
  for (let p = Math.max(0, from); p + hop < Math.min(audio.length, to); p += hop / 2) { let en = 0; for (let i = p; i < p + hop; i++) en += audio[i] * audio[i]; if (en < bestE) { bestE = en; best = p + hop / 2; } }
  return Math.round(best);
}
function makeWindows(audio, turns, bySpeaker) {
  const MAX = 27, blocks = [];
  for (const t of turns) { // a block = speech with pauses under 2 s and one speaker
    const b = blocks.at(-1);
    if (b && (!bySpeaker || b.speaker === t.speaker) && t.start - b.end < 2) { b.end = t.end; b.speech += t.end - t.start; }
    else blocks.push({ start: t.start, end: t.end, speech: t.end - t.start, speaker: bySpeaker ? t.speaker : 0 });
  }
  const out = [];
  for (const b of blocks) {
    const s = Math.max(0, Math.floor((b.start - 0.3) * SR)), e = Math.min(audio.length, Math.ceil((b.end + 0.3) * SR));
    const k = Math.ceil((e - s) / (MAX * SR)), cuts = [s];
    // cut where people actually pause (gaps between speech regions), nearest to an even split
    const pauses = []; for (let j = 1; j < turns.length; j++) { const a = turns[j - 1].end, z = turns[j].start; if (a * SR > s && z * SR < e && z - a >= 0.25) pauses.push({ t: Math.round((a + z) / 2 * SR), len: z - a }); }
    for (let i = 1; i < k; i++) {
      const target = s + Math.round(i * (e - s) / k), lo = Math.max(cuts.at(-1) + 5 * SR, target - 7 * SR), hi = Math.min(cuts.at(-1) + 29 * SR, target + 4 * SR);
      const cand = pauses.filter(p => p.t > lo && p.t < hi).sort((a, b) => (Math.abs(a.t - target) / SR - a.len * 4) - (Math.abs(b.t - target) / SR - b.len * 4))[0];
      cuts.push(cand ? cand.t : quietest(audio, target - 3 * SR, target + 3 * SR));
    }
    cuts.push(e);
    for (let i = 0; i + 1 < cuts.length; i++) if (cuts[i + 1] - cuts[i] > 29.5 * SR) { // never past Whisper's 30 s
      const a = cuts[i], b = cuts[i + 1]; cuts.splice(i + 1, 0, quietest(audio, a + Math.floor((b - a) / 2 - 2 * SR), a + Math.floor((b - a) / 2 + 2 * SR))); i--;
    }
    for (let i = 0; i + 1 < cuts.length; i++) if (cuts[i + 1] - cuts[i] > SR / 4) {
      // speech seconds inside this window, used to spot chunks where Whisper skipped words
      const ws = cuts[i] / SR, we = cuts[i + 1] / SR;
      let speech = 0, first = Infinity, last = 0;
      for (const t of turns) { const a = Math.max(ws, t.start), z = Math.min(we, t.end); if (z > a) { speech += z - a; first = Math.min(first, a - ws); last = Math.max(last, z - ws); } }
      out.push({ s: cuts[i], e: cuts[i + 1], speaker: b.speaker, speech, first: first === Infinity ? 0 : first, last });
    }
  }
  return out;
}

// ---------- 4. Whisper decoding with prompts and retries ----------

function repeats(text) { // 0 = no repetition, 1 = the same thing over and over
  const w = text.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, ' ').split(/\s+/).filter(Boolean);
  if (w.length < 12) return 0;
  const grams = []; for (let i = 0; i + 4 <= w.length; i++) grams.push(w.slice(i, i + 4).join(' '));
  const uniq = new Set(grams).size / grams.length; // like Whisper's compression-ratio check
  const sents = text.toLowerCase().split(/[.?!]+/).map(x => x.trim()).filter(x => x.split(' ').length >= 4);
  const sc = {}; let maxSent = 0; for (const x of sents) maxSent = Math.max(maxSent, sc[x] = (sc[x] || 0) + 1);
  return Math.max(1 - uniq, maxSent >= 3 ? 1 : 0);
}
const STOCK = /^(thank you\.?|thanks for watching!?|you|bye\.?|\.+|subtitles by.*|please subscribe.*|transcription by.*)$/i;
const wordCount = (t) => t.split(/\s+/).filter(Boolean).length;
const seeded = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }; // mulberry32
// Whisper can get stuck saying one thing over and over inside a line ("Ted Sorenson, Ted Sorenson, Ted Sorenson...").
// Keep one copy of a phrase of 2-6 words said 3+ times in a row, or of a single word said 4+ times; doubles stay.
function trimLoops(text) {
  const w = text.split(/\s+/).filter(Boolean), key = (x) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const k = w.map(key);
  for (let n = 6; n >= 1; n--) {
    const need = n === 1 ? 4 : 3;
    for (let i = 0; i + n * need <= k.length; i++) {
      let reps = 1;
      while (i + (reps + 1) * n <= k.length && k.slice(i + reps * n, i + (reps + 1) * n).join(' ') === k.slice(i, i + n).join(' ')) reps++;
      if (reps >= need && k.slice(i, i + n).join('')) { w.splice(i + n, (reps - 1) * n); k.splice(i + n, (reps - 1) * n); }
    }
  }
  return w.join(' ');
}

async function decodeWindow(W, audio, win, opts) {
  const { tokenizer, processor, model } = W;
  const tid = (t) => tokenizer.model.tokens_to_ids.get(t);
  const gc = model.generation_config;
  const tsBegin = gc.no_timestamps_token_id + 1, eot = gc.eos_token_id;
  const clip = audio.subarray(win.s, win.e), dur = clip.length / SR;
  const speech = win.speech ?? dur;
  const { input_features } = await processor(clip);
  const enc = (t) => t ? tokenizer.encode(' ' + t.trim(), { add_special_tokens: false }) : [];
  const english = gc.is_multilingual === false;
  const vocabIds = english ? [] : enc(opts.vocab).slice(0, 110); // multilingual Whisper takes the terms as a prompt
  const prevIds = enc(opts.prev).slice(-50);       // carried context: keep the most recent words
  const run = async (usePrev, temperature) => {
    const ids = [], p = [...vocabIds, ...(usePrev ? prevIds : [])];
    if (p.length) ids.push(tid('<|startofprev|>'), ...p);
    const prompt = p.length > 0;
    ids.push(gc.decoder_start_token_id);
    if (gc.is_multilingual !== false) ids.push(tid('<|en|>'), tid('<|transcribe|>')); // English-only models take no language/task tokens
    const lp = new LogitsProcessorList(); lp.push(new MonotonicTimestamps(tsBegin, ids.length));
    // a retry with some randomness draws from a fixed seed (per chunk and temperature), so a file always comes out the same
    const rnd = Math.random; if (temperature) Math.random = seeded(win.s + Math.round(temperature * 1000));
    let out;
    try {
      out = await model.generate({
        inputs: input_features, decoder_input_ids: ids, return_timestamps: true, logits_processor: lp,
        max_new_tokens: Math.min(224, 446 - ids.length),
        ...(temperature ? { do_sample: true, temperature, top_k: 0 } : {}),
      });
    } finally { Math.random = rnd; }
    const all = Array.from(out.data ?? out.sequences.data, Number);
    const seq = all.slice(ids.length);
    if (opts.dbg && self.__rawDbg) opts.dbg({ rawIds: ids.length, rawLen: all.length, head: tokenizer.decode(all.slice(0, ids.length + 12), { skip_special_tokens: false }), tail: tokenizer.decode(all.slice(-8), { skip_special_tokens: false }) });
    const segs = []; let cur = null, buf = [];
    const flush = (endT) => { if (buf.length) { const text = tokenizer.decode(buf, { skip_special_tokens: true }).trim(); if (text) { const st = Math.min(cur ?? 0, dur); segs.push({ start: st, end: Math.max(st, Math.min(endT, dur)), text }); } } buf = []; };
    for (const t of seq) {
      if (t === eot) break;
      if (t >= tsBegin) { const time = (t - tsBegin) * 0.02; if (buf.length) { flush(time); cur = null; } else cur = time; }
      else buf.push(t);
    }
    flush(dur);
    // repair impossible times: a run of sentences squeezed into (almost) no time gets spread evenly by length
    const bad = (x) => x.end - x.start < Math.max(0.3, wordCount(x.text) * 0.1);
    for (let k = 0; k < segs.length; k++) {
      if (k && segs[k].start < segs[k - 1].end) segs[k].start = segs[k - 1].end;
      if (segs[k].end < segs[k].start) segs[k].end = segs[k].start;
    }
    for (let k = 0; k < segs.length; k++) {
      if (!bad(segs[k])) continue;
      let j = k; while (j + 1 < segs.length && bad(segs[j + 1])) j++;
      const from = k ? segs[k - 1].end : 0, to = j + 1 < segs.length ? segs[j + 1].start : dur;
      const w = segs.slice(k, j + 1).map(x => Math.max(1, wordCount(x.text))), tot = w.reduce((a, b) => a + b, 0);
      if (to - from >= 0.3 * (j - k + 1)) { let t = from; for (let q = k; q <= j; q++) { segs[q].start = t; t += (to - from) * w[q - k] / tot; segs[q].end = t; } }
      k = j;
    }
    const text = segs.map(x => x.text).join(' ');
    const n = wordCount(text);
    const rep = repeats(text);
    const covered = segs.length ? Math.min(dur, segs.at(-1).end) - Math.max(0, segs[0].start) : 0;
    // problems: loops, impossible speed, or clearly too few words for the speech in the window
    const loop = rep > 0.45 || n / Math.max(speech, 1) > 6.5 || (segs.length === 1 && STOCK.test(text) && speech > 3);
    const startGap = segs.length ? segs[0].start - (win.first ?? 0) : dur, endGap = segs.length ? (win.last ?? dur) - segs.at(-1).end : dur;
    // (missing seconds at the start or end of a chunk are filled in afterwards, see below, so they need no retry)
    const sparse = speech > 4 && (n / speech < 0.9 || covered < 0.45 * speech || (opts.fill && (startGap > 4 || endGap > 4)));
    const res = { segs, text, n, loop, sparse, rep, t: temperature };
    opts.dbg && opts.dbg({ win: [+(win.s / SR).toFixed(2), +(win.e / SR).toFixed(2)], speech: +speech.toFixed(1), temperature, prompted: !!prompt, text, loop, sparse });
    return res;
  };
  let r = await run(true, 0);
  if (r.loop || r.sparse) {
    // retry without the carried-over context, then with some randomness; keep the best attempt
    const tries = [r];
    for (const [p, t] of [...(prevIds.length ? [[false, 0]] : []), [false, 0.2], [false, 0.4], [false, 0.6]]) { // without carried text, a plain retry would only repeat the first try
      await gate(); const r2 = await run(p, t); tries.push(r2);
      if (!r2.loop && !r2.sparse) break;
    }
    const untimed = (x) => x.segs.length === 1 && x.n > 25; // one long line without times breaks click-to-jump and highlighting
    const score = (x) => (x.loop ? -1000 : 0) + (x.sparse ? -200 : 0) + (untimed(x) ? -150 : 0) + Math.min(x.n, speech * 3.5) - x.rep * 50 - (x.t || 0) * 40;
    r = tries.reduce((a, b) => score(b) > score(a) ? b : a);
    if (r.loop) { // keep the words, cut the loop: drop any sentence already said in this chunk
      const seen = new Set(); r.segs = r.segs.filter(x => { const k = x.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ''); if (seen.has(k)) return false; seen.add(k); return true; });
    }
  }
  if (r.segs.length === 1 && STOCK.test(r.text) && speech < 2) r.segs = []; // a lone "Thank you." over a cough
  let out = r.segs.map(x => ({ start: win.s / SR + x.start, end: win.s / SR + x.end, text: trimLoops(x.text) })).filter(x => x.text);
  // Whisper often stops early at a chunk's edge and leaves out the last (or first) seconds, above all a sentence the
  // edge cuts in two. Where detected speech runs on more than a second past the last words (or starts more than a
  // second before the first), transcribe that piece on its own and join it on, without repeating words.
  if (!opts.fill && r.segs.length) {
    const first = win.first ?? 0, last = win.last ?? dur, t0 = r.segs[0].start, t1 = r.segs.at(-1).end, at = (t) => win.s + Math.round(t * SR);
    if (t0 - first > FILL_GAP) {
      const head = await decodeWindow(W, audio, { s: win.s, e: Math.min(win.e, at(t0 + 0.3)), speech: t0 - first, first, last: t0 }, { ...opts, prev: '', fill: true });
      out = joinPieces(head.segs, out, 'a'); // keep the main chunk's words, it heard them with more context
    }
    if (last - t1 > FILL_GAP) {
      const from = Math.max(0, t1 - 0.3);
      const tail = await decodeWindow(W, audio, { s: at(from), e: win.e, speech: last - t1, first: t1 - from, last: last - from }, { ...opts, prev: '', fill: true });
      out = joinPieces(out, tail.segs);
    }
  }
  return { segs: out, ok: !r.loop && !r.sparse };
}
const FILL_GAP = 1.0; // seconds of detected speech left without words before it is transcribed separately
// Join two runs of segments. A piece transcribed on its own often hears the same words again at the seam, sometimes
// spelled a little differently ("the IHC" / "the LHC"). Find the longest stretch where the end of a and the start of b
// say (nearly) the same words, and keep one copy: trim 'a' drops it from the end of a, trim 'b' from the start of b.
function joinPieces(a, b, trim = 'b') {
  if (!a.length || !b.length) return a.concat(b);
  const words = (t) => t.split(/\s+/).filter(Boolean), key = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
  const near = (x, y) => x === y || (x.length > 3 && y.length > 3 && lev(x, y) <= (Math.min(x.length, y.length) > 6 ? 2 : 1));
  const dist = (x, y) => { // word-level edit distance, words that nearly match count as equal
    let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
    for (let i = 1; i <= x.length; i++) { const cur = [i]; for (let j = 1; j <= y.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (near(x[i - 1], y[j - 1]) ? 0 : 1)); prev = cur; }
    return prev[y.length];
  };
  const aw = words(a.at(-1).text), bw = words(b[0].text), ak = aw.map(key), bk = bw.map(key);
  let cutA = 0, cutB = 0;
  for (let n = Math.min(20, bk.length); n >= 1 && !cutB; n--) { // n words from the start of b ...
    if (!near(bk[n - 1], ak[ak.length - 1])) continue; // the repeat must end where a ends, or it would swallow new words
    let best = null; // ... against m words from the end of a, keeping the closest alignment
    for (let m = Math.max(1, n - 2); m <= Math.min(ak.length, n + 2); m++) {
      const d = dist(ak.slice(-m), bk.slice(0, n));
      if (!best || d < best.d || (d === best.d && Math.abs(m - n) < Math.abs(best.m - n))) best = { m, d };
    }
    if (best && (n >= 2 ? best.d <= Math.floor(Math.max(best.m, n) * 0.35) : best.d === 0 && bk[0].length > 3)) { cutA = best.m; cutB = n; }
  }
  if (cutB && trim === 'a') { const rest = aw.slice(0, aw.length - cutA).join(' '); a = rest ? [...a.slice(0, -1), { ...a.at(-1), text: rest }] : a.slice(0, -1); }
  if (cutB && trim === 'b') { const rest = bw.slice(cutB).join(' '); b = rest ? [{ ...b[0], text: rest }, ...b.slice(1)] : b.slice(1); }
  if (a.length && b.length && b[0].start < a.at(-1).end) b = [{ ...b[0], start: a.at(-1).end }, ...b.slice(1)];
  return a.concat(b);
}


// ---------- main ----------
self.onmessage = async (ev) => {
  if (ev.data && ev.data.type === 'fetched') return; // a download the page did for us (handled above)
  if (ev.data && ev.data.type === 'pause') { paused = true; return; }
  if (ev.data && ev.data.type === 'resume') { paused = false; return; }
  if (!ev.data.cpuRetry) paused = false;
  const { id, audio, mode, speakers, vocab, debug } = ev.data;
  const dbg = (o) => { if (debug) post({ type: 'debug', ...o }); };
  self.__dbg = debug ? dbg : null; if (ev.data.segDtype) self.__segDtype = ev.data.segDtype; if (ev.data.autoStop) AUTO_STOP = ev.data.autoStop; if (ev.data.noPrev !== undefined) self.__noPrev = ev.data.noPrev; if (ev.data.hop) HOP = ev.data.hop; self.__rawDbg = !!ev.data.rawDbg;
  let step = 'Starting';
  const report = (stage, frac = 0) => { step = stage; post({ type: 'progress', id, stage, frac }); };
  try {
    report('Finding speech');
    let turns = await findTurns(audio, report);
    if (!turns.length) { post({ type: 'done', id, segments: [], note: 'No speech found in this file.' }); return; }
    const bySpeaker = !!(speakers && speakers.enabled);
    let prints = null;
    if (bySpeaker) ({ turns, prints } = await diarize(audio, turns, speakers.n, report));
    dbg({ turns: turns.map(t => [+t.start.toFixed(2), +t.end.toFixed(2), t.local, t.speaker || 0]) });
    if (ev.data.diarizeOnly) { post({ type: 'done', id, segments: turns.map(t => ({ start: t.start, end: t.end, text: '', speaker: t.speaker })), prints }); return; }
    const wins = makeWindows(audio, turns, false);
    dbg({ wins: wins.map(w => [+(w.s / SR).toFixed(2), +(w.e / SR).toFixed(2), w.speaker]) });

    await gate();
    report('Loading model');
    let W = await getWhisper(mode);
    const vocabText = (vocab || '').trim() ? 'Glossary: ' + vocab.trim().replace(/\s+/g, ' ') + '.' : '';
    const terms = (vocab || '').split(/[,;\n]+/).map(x => x.trim()).filter(Boolean);
    const resume = ev.data.resume; // picking up a paused or interrupted file: keep what is done, skip those chunks
    let segments = resume && resume.segments ? resume.segments.map(x => ({ ...x })) : [], prev = '', gpuChecked = false;
    const isCommon = (w) => { try { return W.tokenizer.encode(' ' + w.replace(/[^\p{L}'’-]/gu, ''), { add_special_tokens: false }).length === 1; } catch { return false; } };
    const fixTerms = terms.length ? makeFixer(terms.slice(0, 80), isCommon) : null;
    for (let w = 0; w < wins.length; w++) {
      await gate();
      if (resume && wins[w].e / SR <= resume.at + 0.05) continue;
      const opts = { vocab: vocabText, prev };
      let segs;
      try { segs = await decodeWindow(W, audio, wins[w], { ...opts, dbg }); }
      catch (e) { // graphics chip trouble: fall back to the processor and carry on
        if (!W.gpu) throw e;
        report('Switching to processor'); W = await getWhisper(mode, true);
        segs = await decodeWindow(W, audio, wins[w], { ...opts, dbg });
      }
      if (W.gpu && !gpuChecked && wins[w].speech > 4) { // first real chunk on the graphics chip: compare once with the processor
        gpuChecked = true;
        if (!segs.ok) {
          const C = await getWhisper(mode, true), alt = await decodeWindow(C, audio, wins[w], { ...opts, dbg });
          if (alt.ok) { W = C; segs = alt; }
        }
      }
      if (fixTerms) for (const x of segs.segs) x.text = fixTerms(x.text);
      const key = (x) => x.text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      for (const x of segs.segs) {
        const k = key(x), recent = segments.slice(-4).map(key);
        if (k.split(' ').length >= 4 && recent.includes(k)) continue;
        segments.push(x);
      }
      // carry the end of this chunk into the next only when it decoded cleanly and runs straight on
      const next = wins[w + 1];
      prev = self.__noPrev === false && segs.ok && next && next.s - wins[w].e < 3 * SR ? segs.segs.map(x => x.text).join(' ').split(/\s+/).slice(-40).join(' ') : '';
      if (bySpeaker) for (const sg of segments) if (!sg.speaker) { let best = 0, sp = 1; for (const t of turns) { const o = Math.min(sg.end, t.end) - Math.max(sg.start, t.start); if (o > best) { best = o; sp = t.speaker; } } sg.speaker = sp; }
      post({ type: 'partial', id, segments, frac: (w + 1) / wins.length, at: wins[w].e / SR, gpu: W.gpu });
    }
    if (bySpeaker) for (const sg of segments) { // the voice that overlaps this sentence most
      let best = 0, sp = 0;
      for (const t of turns) { if (t.end < sg.start) continue; if (t.start > sg.end) break; const o = Math.min(sg.end, t.end) - Math.max(sg.start, t.start); if (o > best) { best = o; sp = t.speaker; } }
      if (!sp) { let bd = Infinity; for (const t of turns) { const d = Math.min(Math.abs(t.start - sg.start), Math.abs(t.end - sg.start)); if (d < bd) { bd = d; sp = t.speaker; } } }
      sg.speaker = sp || 1;
    }
    post({ type: 'done', id, segments, gpu: W.gpu, prints });
  } catch (err) {
    const usedGPU = gpuOK && !ev.data.cpuRetry;
    if (usedGPU) { // graphics chip trouble (it can stop working after sleep or under memory pressure): redo the file on the processor
      gpuOK = false; spkP = null; for (const k of Object.keys(loaded)) if (!k.endsWith('-cpu')) delete loaded[k];
      post({ type: 'progress', id, stage: 'Graphics chip problem, redoing on the processor', frac: 0 });
      return self.onmessage({ data: { ...ev.data, cpuRetry: true } });
    }
    post({ type: 'error', id, message: step.replace(/\s*\d+%$/, '') + ': ' + String(err && err.message || err) });
  }
};
post({ type: 'ready' });
cleanOldModels().then((freed) => { if (freed > 1e6) post({ type: 'cleaned', freed }); });
