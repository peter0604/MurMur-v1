{
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
// voiceprints: 256 numbers per speaker, stored as 8-bit base64 (direction is all that matters for matching)
const vEnc = (v) => { let m = 0; for (const x of v) m = Math.max(m, Math.abs(x)); m = m || 1; const q = new Int8Array(v.length); for (let i = 0; i < v.length; i++) q[i] = Math.round(v[i] * 127 / m); let s = ''; for (const b of new Uint8Array(q.buffer)) s += String.fromCharCode(b); return btoa(s); };
const vDec = (s) => { const q = new Int8Array(Uint8Array.from(atob(s), c => c.charCodeAt(0)).buffer); const v = new Float32Array(q.length); let n = 0; for (let i = 0; i < q.length; i++) { v[i] = q[i]; n += q[i] * q[i]; } n = Math.sqrt(n) || 1; for (let i = 0; i < v.length; i++) v[i] /= n; return v; };
const vDot = (a, b) => { let x = 0; for (let i = 0; i < a.length; i++) x += a[i] * b[i]; return x; };
const vMean = (list) => { if (!list.length) return null; const vs = list.map(vDec), c = new Float32Array(vs[0].length); for (const v of vs) for (let i = 0; i < c.length; i++) c[i] += v[i]; let n = 0; for (const x of c) n += x * x; n = Math.sqrt(n) || 1; for (let i = 0; i < c.length; i++) c[i] /= n; return c; };
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
const fmtDur = (s) => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? h + 'h ' + m + 'm' : m ? m + 'm' + (x ? ' ' + x + 's' : '') : x + 's'; };
const fmtDate = (t) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const MODES = { cheetah: 'Cheetah', dolphin: 'Dolphin', whale: 'Whale', distil: 'English', live: 'Live' };
// right-to-left only when most letters are Hebrew/Arabic (a few Hebrew terms in an English lecture stay left-to-right)
const rtlText = (t) => { const r = (t.match(/[\u0590-\u06ff]/g) || []).length, l = (t.match(/\p{L}/gu) || []).length; return l > 0 && r / l > 0.5; };
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 2200); }

// ---------- languages Claude can translate a transcript into ----------
const LANGS = ['English', 'Spanish', 'Portuguese', 'French', 'Italian', 'German', 'Dutch', 'Polish', 'Danish', 'Japanese', 'Korean', 'Hungarian', 'Czech', 'Chinese', 'Hebrew', 'Russian',
  ...'Afrikaans Arabic Armenian Azerbaijani Belarusian Bosnian Bulgarian Catalan Croatian Estonian Finnish Galician Greek Hindi Icelandic Indonesian Kannada Kazakh Latvian Lithuanian Macedonian Malay Maori Marathi Nepali Norwegian Persian Romanian Serbian Slovak Slovenian Swahili Swedish Tagalog Tamil Thai Turkish Ukrainian Urdu Vietnamese Welsh'.split(' '),
  ...'Albanian Amharic Assamese Bashkir Basque Bengali Breton Burmese Cantonese Faroese Georgian Gujarati Haitian Hausa Hawaiian Javanese Khmer Lao Latin Lingala Luxembourgish Malagasy Malayalam Maltese Mongolian Nynorsk Occitan Pashto Punjabi Sanskrit Shona Sindhi Sinhala Somali Sundanese Tajik Tatar Telugu Tibetan Turkmen Uzbek Yiddish Yoruba'.split(' ')];
$('#aiLang').innerHTML = LANGS.map(l => `<option>${l}</option>`).join('');
$('#aiLang').value = 'Hebrew';

// ---------- storage (IndexedDB, falls back to memory) ----------
let db = null; const mem = { files: new Map(), folders: new Map() };
const idb = new Promise(res => {
  try {
    const r = indexedDB.open('murmur', 1);
    r.onupgradeneeded = () => { r.result.createObjectStore('files', { keyPath: 'id' }); r.result.createObjectStore('folders', { keyPath: 'id' }); };
    r.onsuccess = () => { db = r.result; res(); }; r.onerror = () => res();
  } catch { res(); }
});
// A write counts only once its transaction completes: a full disk shows up there, not as a thrown error
function idbWrite(store, fn) {
  return new Promise((res, rej) => {
    if (!db) return res();
    let t; try { t = db.transaction(store, 'readwrite'); fn(t.objectStore(store)); } catch (e) { return rej(e); }
    t.oncomplete = () => res(); t.onabort = t.onerror = () => rej(t.error || new Error('the browser refused the save'));
  });
}
let saveWarnedAt = 0;
function saveFailed(e) {
  console.warn('local save failed', e);
  if (Date.now() - saveWarnedAt < 30000) return; saveWarnedAt = Date.now();
  const full = e && (e.name === 'QuotaExceededError' || /quota|space/i.test(e.message || ''));
  info(full ? 'Storage is full' : 'Could not save',
    `<p>${full ? 'This browser has no room left for Murmur, so the latest change was <b>not saved</b> on this device.' : 'The browser refused to save the latest change on this device (' + esc(e && (e.message || e.name) || 'unknown error') + ').'} It stays visible until you close or reload the page.</p>` +
    (full ? '<p>To make room: delete files you no longer need (their audio takes the most space), or free up disk space on this computer. Then make the change again.</p>' : ''));
  storage.update();
}
async function putLocal(store, obj) { mem[store].set(obj.id, obj); return idbWrite(store, s => s.put(obj)).catch(saveFailed); }
async function delLocal(store, id) { mem[store].delete(id); return idbWrite(store, s => s.delete(id)).catch(saveFailed); }
async function put(store, obj) { obj.updated = Date.now(); await putLocal(store, obj); cloud.push(store, obj); }
async function del(store, id) { const f = mem[store].get(id); await delLocal(store, id); if (store === 'files' && f) cloud.remove(id); }
async function loadAll() {
  await idb; if (!db) return;
  for (const s of ['files', 'folders']) await new Promise(r => { try { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => { q.result.forEach(o => mem[s].set(o.id, o)); r(); }; q.onerror = r; } catch { r(); } });
}
// Browsers may clear a site's storage when the disk runs low (Safari also after weeks without a visit)
// unless the site is granted persistent storage. Ask once a file is added, and show the space used.
const storage = (() => {
  const S = navigator.storage;
  const gb = (b) => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : Math.max(1, Math.round(b / 1e6)) + ' MB';
  let asked = false;
  async function protect() {
    if (asked || !S || !S.persist) return; asked = true;
    try { if (!(await S.persisted())) await S.persist(); } catch {}
    update();
  }
  async function update() {
    const el = $('#storeState'); if (!el || !S || !S.estimate) return;
    try {
      const [{ usage = 0, quota = 0 }, kept] = await Promise.all([S.estimate(), S.persisted ? S.persisted().catch(() => false) : false]);
      const nearlyFull = quota > 0 && usage / quota > 0.85;
      el.textContent = nearlyFull ? `Storage almost full: ${gb(usage)} of ${gb(quota)}` : `Browser storage used: ${gb(usage)}`;
      el.className = 'sync ' + (nearlyFull ? 'full' : kept ? 'ok' : 'off');
      el.title = (kept ? 'Protected: the browser will not clear Murmur\'s files on its own.' : 'Not protected: the browser may clear Murmur\'s files if the disk runs low.') + (quota ? ` Room for about ${gb(quota)}.` : '');
    } catch {}
  }
  return { protect, update };
})();
const files = () => [...mem.files.values()].sort((a, b) => b.uploaded - a.uploaded);
const folders = () => [...mem.folders.values()].sort((a, b) => a.name.localeCompare(b.name));

// ---------- capabilities ----------
const cap = { downloads: null, dictation: null, sample: null };
if (window.claude && claude.use) for (const k of Object.keys(cap)) claude.use(k).then(v => cap[k] = v).catch(() => {});

async function saveFile(filename, data) {
  if (!cap.downloads) { if (typeof data === 'string') { $('#copyTa').value = data; $('#dCopy').showModal(); } else toast('Saving files is not available in this view'); return; }
  try { await cap.downloads.save({ filename, data }); } catch (e) { if (e && e.code !== 'declined') toast('Could not save: ' + (e.message || e.code)); }
}
async function copy(text) { try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); } catch { $('#copyTa').value = text; $('#dCopy').showModal(); } }

// ---------- audio: decode, restore, resample to 16 kHz mono ----------

// ---------- long recordings: read .m4a/.mp4/.mov piece by piece instead of opening the whole file at once ----------
// The browser's one-shot decoder needs ~4 GB for a 90-minute Voice Memos file and gives up past ~2.5 hours.
// Here the AAC frames are read straight from the file, decoded with WebCodecs and turned into 16 kHz mono a minute at a time.
const fourcc = (dv, o) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
function boxes(dv, s, e) {
  const out = [];
  while (s + 8 <= e) {
    let size = dv.getUint32(s), hdr = 8; const type = fourcc(dv, s + 4);
    if (size === 1) { size = Number(dv.getBigUint64(s + 8)); hdr = 16; } else if (size === 0) size = e - s;
    if (size < hdr || s + size > e) break;
    out.push({ type, s: s + hdr, e: s + size }); s += size;
  }
  return out;
}
const child = (dv, b, type) => b && boxes(dv, b.s, b.e).find(x => x.type === type);
function esdsConfig(dv, s, e) { // AudioSpecificConfig from an esds box
  let p = s + 4;
  const desc = () => { const tag = dv.getUint8(p++); let len = 0, b; do { b = dv.getUint8(p++); len = (len << 7) | (b & 0x7f); } while (b & 0x80); return { tag, len }; };
  while (p < e) {
    const d = desc();
    if (d.tag === 0x03) { p += 2; const fl = dv.getUint8(p++); if (fl & 0x80) p += 2; if (fl & 0x40) p += dv.getUint8(p) + 1; if (fl & 0x20) p += 2; }
    else if (d.tag === 0x04) { if (dv.getUint8(p) !== 0x40) return null; p += 13; }
    else if (d.tag === 0x05) return new Uint8Array(dv.buffer, dv.byteOffset + p, d.len).slice();
    else p += d.len;
  }
  return null;
}
async function mp4AudioTrack(blob) {
  const rd = async (o, n) => new DataView(await blob.slice(o, o + n).arrayBuffer());
  let off = 0, moov = null;
  while (off + 8 <= blob.size) { // top-level boxes; only moov is read whole (a few MB at most)
    const h = await rd(off, 16); let size = h.getUint32(0), hdr = 8; const type = fourcc(h, 4);
    if (size === 1) { size = Number(h.getBigUint64(8)); hdr = 16; } else if (size === 0) size = blob.size - off;
    if (size < 8) return null;
    if (type === 'moov') { moov = await rd(off + hdr, size - hdr); break; }
    off += size;
  }
  if (!moov) return null;
  for (const trak of boxes(moov, 0, moov.byteLength).filter(b => b.type === 'trak')) {
    const mdia = child(moov, trak, 'mdia'), hdlr = child(moov, mdia, 'hdlr');
    if (!hdlr || fourcc(moov, hdlr.s + 8) !== 'soun') continue;
    const mdhd = child(moov, mdia, 'mdhd'), v1 = moov.getUint8(mdhd.s) === 1;
    const timescale = moov.getUint32(mdhd.s + (v1 ? 20 : 12)), dur = v1 ? Number(moov.getBigUint64(mdhd.s + 24)) : moov.getUint32(mdhd.s + 16);
    const stbl = child(moov, child(moov, mdia, 'minf'), 'stbl'); if (!stbl) continue;
    const stsd = child(moov, stbl, 'stsd'), entry = boxes(moov, stsd.s + 8, stsd.e)[0];
    if (!entry || entry.type !== 'mp4a') return null;
    let cfg = null; for (let p = entry.s; p + 8 < entry.e; p++) if (fourcc(moov, p + 4) === 'esds') { cfg = esdsConfig(moov, p + 8, p + moov.getUint32(p)); break; }
    if (!cfg) return null;
    const RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350], fi = ((cfg[0] & 7) << 1) | (cfg[1] >> 7);
    const sr = RATES[fi] || (moov.getUint32(entry.s + 24) >>> 16) || timescale, ch = ((cfg[1] >> 3) & 15) || moov.getUint16(entry.s + 16);
    const stsz = child(moov, stbl, 'stsz'), fixed = moov.getUint32(stsz.s + 4), n = moov.getUint32(stsz.s + 8);
    const sizes = new Uint32Array(n); for (let i = 0; i < n; i++) sizes[i] = fixed || moov.getUint32(stsz.s + 12 + i * 4);
    const co = child(moov, stbl, 'stco') || child(moov, stbl, 'co64'), wide = co.type === 'co64', nc = moov.getUint32(co.s + 4);
    const chunkOff = new Float64Array(nc); for (let i = 0; i < nc; i++) chunkOff[i] = wide ? Number(moov.getBigUint64(co.s + 8 + i * 8)) : moov.getUint32(co.s + 8 + i * 4);
    const stsc = child(moov, stbl, 'stsc'), ns = moov.getUint32(stsc.s + 4), runs = [];
    for (let i = 0; i < ns; i++) runs.push([moov.getUint32(stsc.s + 8 + i * 12) - 1, moov.getUint32(stsc.s + 12 + i * 12)]);
    const offsets = new Float64Array(n); let k = 0;
    for (let r = 0; r < runs.length && k < n; r++) {
      const last = r + 1 < runs.length ? runs[r + 1][0] : nc;
      for (let c = runs[r][0]; c < last && k < n; c++) { let o = chunkOff[c]; for (let j = 0; j < runs[r][1] && k < n; j++) { offsets[k] = o; o += sizes[k++]; } }
    }
    let skip = 0; const elst = child(moov, child(moov, trak, 'edts'), 'elst'); // encoder priming to drop, as players do
    if (elst && moov.getUint32(elst.s + 4)) { const ev1 = moov.getUint8(elst.s) === 1, mt = ev1 ? Number(moov.getBigInt64(elst.s + 16)) : moov.getInt32(elst.s + 12); if (mt > 0) skip = mt / timescale; }
    return { codec: 'mp4a.40.' + (cfg[0] >> 3 || 2), cfg, sr, ch: ch || 1, duration: dur / timescale, sizes, offsets, n, skip };
  }
  return null;
}
function restoreChain(off, node) { // hum/rumble cut, hiss cut, speech presence lift, level evening
  const hp = off.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 90;
  const notch = off.createBiquadFilter(); notch.type = 'notch'; notch.frequency.value = 50; notch.Q.value = 8;
  const lp = off.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 7000;
  const pk = off.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 2500; pk.gain.value = 4;
  const comp = off.createDynamicsCompressor(); comp.threshold.value = -32; comp.ratio.value = 6; comp.knee.value = 10;
  node.connect(hp); hp.connect(notch); notch.connect(lp); lp.connect(pk); pk.connect(comp); return comp;
}
async function decodeStreaming(blob, restore, onProgress, gate) {
  if (typeof AudioDecoder === 'undefined') return null;
  const t = await mp4AudioTrack(blob).catch(() => null); if (!t || !t.n) return null;
  const conf = { codec: t.codec, sampleRate: t.sr, numberOfChannels: t.ch, description: t.cfg };
  if (!(await AudioDecoder.isConfigSupported(conf).catch(() => ({}))).supported) return null;
  const SR = 16000, PAD = Math.round(t.sr * 0.5), CH = t.sr * 60;
  const out = new Float32Array(Math.ceil(t.duration * SR) + SR * 2); let outN = 0;
  let pend = new Float32Array(PAD + CH + PAD + t.sr * 2), pendN = PAD, pendAbs = -PAD, inRate = t.sr; // starts with half a second of silence as left context
  async function render(upto, final) { // turn pend[0, upto) into 16 kHz and keep the middle part
    const R = SR / inRate, ab = new AudioBuffer({ length: upto, sampleRate: inRate, numberOfChannels: 1 }); ab.copyToChannel(pend.subarray(0, upto), 0);
    const off = new OfflineAudioContext(1, Math.max(1, Math.ceil(upto * R)), SR), src = off.createBufferSource(); src.buffer = ab;
    (restore ? restoreChain(off, src) : src).connect(off.destination); src.start();
    const r = (await off.startRendering()).getChannelData(0);
    const keepFrom = pendAbs + PAD, keepTo = final ? pendAbs + upto : pendAbs + upto - PAD; // absolute input samples
    const a = Math.round(Math.max(0, keepFrom) * R), b = Math.round(keepTo * R), base = pendAbs * R;
    for (let i = a; i < b && outN < out.length; i++) { const j = Math.round(i - base); out[outN++] = j >= 0 && j < r.length ? r[j] : 0; }
  }
  let err = null, queue = [], skipLeft = t.skip || 0;
  const dec = new AudioDecoder({ output: (ad) => { queue.push(ad); }, error: (e) => { err = e; } });
  dec.configure(conf);
  async function drain() {
    for (const ad of queue) {
      inRate = ad.sampleRate; const nch = ad.numberOfChannels, all = new Float32Array(ad.numberOfFrames);
      let drop = Math.min(all.length, Math.round(skipLeft * inRate)); skipLeft -= drop / inRate; const n = all.length - drop, tmp = all;
      if (pendN + n > pend.length) { const p2 = new Float32Array(pendN + n + CH); p2.set(pend.subarray(0, pendN)); pend = p2; }
      for (let c = 0; c < nch; c++) { ad.copyTo(tmp, { planeIndex: c, format: 'f32-planar' }); for (let i = 0; i < n; i++) pend[pendN + i] += tmp[i + drop] / nch; }
      pendN += n; ad.close();
      if (pendN >= PAD + CH + PAD) { // one minute ready (with half a second of context either side)
        await render(PAD + CH + PAD, false);
        pend.copyWithin(0, CH, pendN); pend.fill(0, pendN - CH); pendN -= CH; pendAbs += CH;
      }
    }
    queue = [];
  }
  const BATCH = 1500; let ts = 0;
  for (let i = 0; i < t.n; i += BATCH) {
    if (gate) await gate();
    const j = Math.min(t.n, i + BATCH), start = t.offsets[i], end = t.offsets[j - 1] + t.sizes[j - 1];
    const bytes = new Uint8Array(await blob.slice(start, end).arrayBuffer());
    for (let k = i; k < j; k++) {
      const o = t.offsets[k] - start;
      dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round(ts), data: bytes.subarray(o, o + t.sizes[k]) }));
      ts += 1024 / t.sr * 1e6;
    }
    await dec.flush(); if (err) throw err;
    await drain(); onProgress && onProgress(j / t.n);
  }
  dec.close();
  if (pendN > PAD) await render(pendN, true);
  const audio = out.subarray(0, outN);
  if (restore) { let p = 0; for (const v of audio) p = Math.max(p, Math.abs(v)); if (p > 0) { const g = 0.95 / p; for (let i = 0; i < audio.length; i++) audio[i] *= g; } }
  return { audio, duration: audio.length / SR };
}
async function decode(blob, restore, onProgress, gate) {
  const sr = 16000;
  try { const r = await decodeStreaming(blob, restore, onProgress, gate); if (r && r.audio.length > sr) return r; } catch (e) { console.warn('streaming decode failed, using the one-shot decoder', e); }
  const buf = await blob.arrayBuffer();
  // decoding straight into a 16 kHz context keeps a 90-minute lecture around 350 MB instead of 2 GB
  let ctx; try { ctx = new AudioContext({ sampleRate: sr }); } catch { ctx = new (window.AudioContext || window.webkitAudioContext)(); }
  let ab;
  try { ab = await ctx.decodeAudioData(buf); } finally { ctx.close(); }
  const len = Math.ceil(ab.duration * sr), duration = ab.duration;
  if (!restore && ab.sampleRate === sr) { // fast path: mix to mono without another render
    const out = new Float32Array(ab.length);
    for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < d.length; i++) out[i] += d[i] / ab.numberOfChannels; }
    return { audio: out, duration };
  }
  const off = new OfflineAudioContext(1, len, sr);
  const src = off.createBufferSource(); src.buffer = ab;
  let node = src;
  if (restore) node = restoreChain(off, node);
  node.connect(off.destination); src.start();
  const out = (await off.startRendering()).getChannelData(0);
  if (restore) { let p = 0; for (const v of out) p = Math.max(p, Math.abs(v)); if (p > 0) { const g = 0.95 / p; for (let i = 0; i < out.length; i++) out[i] *= g; } }
  return { audio: out, duration };
}


// ---------- account copy: transcripts and folders (not audio) saved privately to the user's Claude account ----------
const cloud = (() => {
  let store = null, uid = null, col = null, ready = false, seeded = false, chain = Promise.resolve(), applying = Promise.resolve();
  const timers = {};
  const tomb = () => { try { return new Set(JSON.parse(localStorage.getItem('murmur-deleted') || '[]')); } catch { return new Set(); } };
  const setTomb = (t) => { try { localStorage.setItem('murmur-deleted', JSON.stringify([...t])); } catch {} };
  const state = (txt, cls) => { const el = $('#syncState'); if (el) { el.textContent = txt; el.className = 'sync ' + (cls || ''); } };
  const b64 = (u8) => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
  const unb64 = (s) => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  async function pack(segs) { // segments as compact rows, gzipped: a 90-minute lecture is ~50 KB
    const rows = segs.map(x => [Math.round(x.start * 100) / 100, Math.round(x.end * 100) / 100, x.speaker || 0, x.text]);
    const gz = await new Response(new Blob([JSON.stringify(rows)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    return b64(new Uint8Array(gz));
  }
  async function unpack(str) {
    const txt = await new Response(new Blob([unb64(str)]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    return JSON.parse(txt).map(([start, end, sp, text]) => ({ start, end, text, ...(sp ? { speaker: sp } : {}) }));
  }
  const fileDoc = async (f) => ({ kind: 'file', id: f.id, name: f.name, fileName: f.fileName || '', uploaded: f.uploaded, duration: f.duration || 0, mode: f.mode, status: 'done', folder: f.folder || '', settings: f.settings || {}, note: f.note || '', engine: f.engine || '', speakerNames: f.speakerNames || {}, autoNames: f.autoNames || null, voices: f.voices || null, mergedFrom: f.mergedFrom || null, updated: f.updated || Date.now(), seg: await pack(f.segments || []) });
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const serial = (fn) => (chain = chain.then(async () => { // one write at a time, one retry for passing trouble
    try { await fn(); }
    catch (e) {
      if (e && (e.code === 'unavailable' || e.code === 'resource_exhausted')) { await wait(3000 + Math.random() * 3000); try { await fn(); return; } catch (e2) { e = e2; } }
      if (e && e.code === 'quota_exceeded') toast('Account storage is full; new transcripts stay on this device');
      state('Some changes are only on this device', 'off');
    }
  }));
  async function writeFile(id) {
    const f = mem.files.get(id); if (!f || f.status !== 'done' || !(f.segments || []).length) return;
    const body = await fileDoc(f);
    if (JSON.stringify(body).length > 250000) { // too long for one saved document; stays on this device
      if (!f.tooBig) { f.tooBig = true; putLocal('files', f); toast(`"${f.name}" is too long for the account copy; it stays on this device`); if (view.id === id) renderTranscript(); }
      return;
    }
    if (f.tooBig) { delete f.tooBig; putLocal('files', f); }
    state('Saving…', 'busy');
    await col.doc('f-' + id).set(body);
    f.synced = uid; putLocal('files', f); state('Saved to your account', 'ok');
  }
  async function writeFolders() {
    state('Saving…', 'busy');
    await col.doc('folders').set({ kind: 'folders', list: folders().map(x => ({ id: x.id, name: x.name, vocab: x.vocab || '', voices: x.voices || [], updated: x.updated || 0 })), updated: Date.now() });
    state('Saved to your account', 'ok');
  }
  function push(kind, obj) {
    if (!ready) return;
    const key = kind === 'files' ? 'f-' + obj.id : 'folders';
    clearTimeout(timers[key]);
    timers[key] = setTimeout(() => serial(() => kind === 'files' ? writeFile(obj.id) : writeFolders()), 1200);
  }
  function remove(id) {
    const t = tomb(); t.add(id); setTomb(t);
    if (!ready) return;
    clearTimeout(timers['f-' + id]);
    serial(async () => { await col.doc('f-' + id).delete(); const t2 = tomb(); t2.delete(id); setTomb(t2); });
  }
  async function apply(snap) {
    const t = tomb(); let changed = false; const seen = new Set();
    for (const d of snap.docs) {
      const data = d.data(); if (!data) continue;
      if (d.id === 'folders') {
        for (const x of data.list || []) { const loc = mem.folders.get(x.id); if (!loc || (loc.updated || 0) < (x.updated || 0)) { putLocal('folders', { ...loc, ...x }); changed = true; } else if ((loc.updated || 0) > (x.updated || 0)) push('folders', loc); }
        continue;
      }
      if (data.kind !== 'file') continue;
      seen.add(data.id);
      if (t.has(data.id)) { remove(data.id); continue; }
      const loc = mem.files.get(data.id);
      if (loc && (loc.status === 'queued' || loc.status === 'working' || loc.status === 'paused')) continue;
      if (editing && view.id === data.id) continue; // being edited here: these edits are newer and get saved up when done
      if (!loc || (loc.updated || 0) < (data.updated || 0)) {
        try {
          const segments = await unpack(data.seg);
          const { seg, kind, live, ...meta } = data;
          putLocal('files', { ...meta, audio: loc?.audio || null, segments, synced: uid }); changed = true;
        } catch {}
      } else if ((loc.updated || 0) > (data.updated || 0)) push('files', loc);
    }
    const gone = (id) => { const loc = mem.files.get(id); if (loc && loc.synced === uid && loc.status === 'done') { delLocal('files', id); changed = true; if (view.id === id) go(''); } };
    for (const ch of snap.docChanges()) if (ch.type === 'removed' && ch.doc.id.startsWith('f-')) gone(ch.doc.id.slice(2)); // deleted on another device
    if (!seeded && !snap.metadata.fromCache) { // first full look: copy up what exists only here; drop what another device deleted while this one was away
      seeded = true;
      for (const f of files()) if (f.status === 'done' && !seen.has(f.id) && !t.has(f.id)) { if (f.synced === uid) gone(f.id); else push('files', f); }
      const cloudFolders = new Set((snap.docs.find(d => d.id === 'folders')?.data()?.list || []).map(x => x.id));
      if (folders().some(x => !cloudFolders.has(x.id))) push('folders', {});
      for (const id of t) if (!seen.has(id)) { t.delete(id); setTomb(t); }
    }
    if (changed) { render(); if (view.id) renderTranscript(); }
    state('Saved to your account', 'ok');
  }
  async function start() {
    state('Only on this device', 'off');
    if (!(window.claude && claude.use)) return;
    try {
      [store, uid] = await Promise.all([claude.use('db'), claude.use('user').then(u => u ? u.id() : null)]);
    } catch { return; }
    if (!store || !uid) return;
    col = store.collection('data/users/' + uid);
    state('Connecting to your account…', 'busy');
    const timer = setTimeout(() => state('Account copy not reachable yet; saved on this device', 'off'), 10000);
    col.onSnapshot((snap) => { if (!snap.metadata.fromCache) clearTimeout(timer); ready = true; applying = applying.then(() => apply(snap)).catch(() => {}); },
      () => { clearTimeout(timer); ready = false; state('Account copy unavailable; saved on this device', 'off'); });
  }
  return { start, push, remove };
})();

// ---------- worker queue ----------
const APP_VER = '2026-12-21b';
let worker = null; const queue = []; let busy = null, sentId = null;
function getWorker() {
  if (worker) return worker;
  worker = new Worker('worker.js?v=' + APP_VER, { type: 'module' }); // the version stops an old cached worker from running with a new page
  worker.onmessage = (e) => {
    const m = e.data; const f = busy && mem.files.get(busy);
    if (m.type === 'fetch') { // the worker couldn't download a model file itself
      fetch(m.url, { cache: 'reload' }).then(async r => { const buf = await r.arrayBuffer(); worker && worker.postMessage({ type: 'fetched', req: m.req, status: r.status, buf }, [buf]); })
        .catch(err => worker && worker.postMessage({ type: 'fetched', req: m.req, error: String(err && err.message || err) }));
      return;
    }
    if (m.type === 'cleaned') { toast(`Freed ${Math.round(m.freed / 1e6)} MB of old model files`); storage.update(); return; }
    if (m.type === 'load') { if (f && !m.cached) { const nm = { 'distil-small.en': 'speech model', 'pyannote-segmentation-3.0': 'speech detector', 'wespeaker-voxceleb-resnet34-LM': 'voice model' }[m.model] || m.model; f.stage = `Downloading ${nm} (first time only) ${m.total ? Math.round(m.loaded / m.total * 100) + '%' : ''}`; f.frac = m.total ? m.loaded / m.total : 0; if (f.status !== 'paused') tick(f); } return; }
    if (m.type === 'held') { if (f && f.status === 'paused') { f.held = true; tick(f); } return; }
    if (!f || m.id !== f.id) return;
    if (m.type === 'progress') { if (m.stage === 'Loading model') f.t0 = 0; f.stage = m.stage + (m.frac ? ' ' + Math.round(m.frac * 100) + '%' : ''); f.frac = m.frac; tick(f); }
    if (m.type === 'partial') {
      f.segments = m.segments; f.frac = m.frac; f.engine = m.gpu ? 'graphics chip' : 'processor'; f.resumeAt = m.at; f.resumeFrac = m.frac; if (f.status === 'paused') f.pausedPct = Math.round(m.frac * 100);
      if (!f.savedAt || performance.now() - f.savedAt > 20000) { f.savedAt = performance.now(); persist(f); }
      f.t0 ||= performance.now() - 1; const el = (performance.now() - f.t0) / 1000, left = m.frac > 0.03 ? el / m.frac * (1 - m.frac) : 0;
      f.stage = 'Transcribing ' + Math.round(m.frac * 100) + '%' + (left > 20 ? ' · ~' + (left < 90 ? Math.round(left) + ' s' : Math.round(left / 60) + ' min') + ' left' : '');
      tick(f); if (view.id === f.id) renderTranscript();
    }
    if (m.type === 'done') { f.resumeAt = 0; f.resumeFrac = 0; f.segments = m.segments; f.voices = null; f.autoNames = null; if (m.prints && Object.keys(m.prints).length) { f.voices = {}; for (const [k, v] of Object.entries(m.prints)) f.voices[k] = vEnc(v); autoName(f); } f.status = 'done'; f.stage = ''; f.note = m.note || ''; f.engine = m.gpu ? 'graphics chip' : 'processor'; delete f.t0; put('files', strip(f)).then(storage.update); next(); render(); if (view.id === f.id) renderTranscript(); }
    if (m.type === 'error') { f.status = 'error'; f.stage = m.message; put('files', strip(f)); try { worker.terminate(); } catch {} worker = null; next(); render(); } // a fresh worker for the next file
  };
  worker.onerror = (e) => { const f = busy && mem.files.get(busy); if (f) { f.status = 'error'; f.stage = 'Transcriber stopped: ' + (e.message || 'it may have run out of memory'); put('files', strip(f)); } try { worker.terminate(); } catch {} worker = null; next(); render(); };
  return worker;
}
const spk = (f, n) => (f.speakerNames && f.speakerNames[n]) || 'Speaker ' + n;
const strip = (f) => { const { frac, stage, t0, savedAt, held, ...rest } = f; return f.status === 'error' ? { ...rest, stage } : rest; };
function persist(f) { idbWrite('files', s => s.put(strip(f))).catch(saveFailed); } // progress only: no account copy, keeps the live object
function enqueue(id) { queue.push(id); if (!busy) next(); }
let wake = null;
async function keepAwake(on) { // stop the screen sleeping mid-lecture; ignored where not allowed
  try { if (on && !wake && navigator.wakeLock) wake = await navigator.wakeLock.request('screen'); if (!on && wake) { await wake.release(); wake = null; } } catch { wake = null; }
}
const holding = () => files().some(x => x.status === 'paused');
const waitWhilePaused = async (id) => { while (mem.files.get(id)?.status === 'paused') await new Promise(r => setTimeout(r, 300)); };
async function next() {
  busy = null; sentId = null; if (holding()) { keepAwake(false); render(); return; } // a paused file holds the queue until it is resumed
  const id = queue.shift(); if (!id) { keepAwake(false); return; }
  const f = mem.files.get(id); if (!f) return next();
  busy = id; f.status = 'working'; f.stage = 'Preparing audio'; tick(f);
  try {
    const { audio, duration } = await decode(f.audio, f.settings.restore, (p) => { f.stage = 'Preparing audio ' + Math.round(p * 100) + '%'; f.frac = p * 0.02; tick(f); }, () => waitWhilePaused(id));
    await waitWhilePaused(id); if (!mem.files.has(id)) return next();
    f.duration = duration; put('files', strip(f)); render();
    keepAwake(true);
    const g = mem.files.get(id), resume = g.resumeAt > 0 && (g.segments || []).length ? { at: g.resumeAt, segments: g.segments } : null;
    if (resume) { g.frac = g.resumeFrac || 0; g.stage = 'Picking up where it stopped'; tick(g); }
    sentId = id;
    getWorker().postMessage({ id, audio, mode: g.mode, speakers: g.settings.speakers, vocab: g.settings.vocab || '', resume }, [audio.buffer]);
  } catch (e) {
    f.status = 'error'; f.stage = /unable to decode|memory|allocation/i.test(String(e && e.message || e)) ? 'Your browser ran out of memory opening this recording (' + (e.message || e) + '). Close other tabs and press Transcribe again, or save it as .m4a' : 'Could not read this audio format in your browser (' + (e.message || e) + ')'; put('files', strip(f)); render(); next();
  }
}
function tick(f) { // update one row's status without re-rendering the table
  const cell = document.querySelector(`[data-st="${f.id}"]`);
  if (cell) cell.innerHTML = statusHTML(f); else render();
}


// ---------- pause / resume ----------
function pauseFile(id) {
  const f = mem.files.get(id); if (!f || (f.status !== 'working' && f.status !== 'queued')) return;
  f.status = 'paused'; f.stage = ''; f.pausedPct = Math.round((f.resumeFrac || 0) * 100);
  f.held = !(busy === id && sentId === id); // not yet with the transcriber: stops at once
  if (busy === id && sentId === id && worker) worker.postMessage({ type: 'pause' });
  persist(f); keepAwake(false); render(); toast('Paused. Nothing else transcribes until you resume');
}
function resumeFile(id) {
  const f = mem.files.get(id); if (!f || f.status !== 'paused') return;
  f.held = false;
  if (busy === id) { f.status = 'working'; if (worker && sentId === id) worker.postMessage({ type: 'resume' }); keepAwake(true); persist(f); render(); return; }
  f.status = 'queued'; persist(f);
  const qi = queue.indexOf(id); if (qi >= 0) queue.splice(qi, 1); queue.unshift(id);
  render(); if (!busy) next();
}

// ---------- list view ----------
let view = { folder: '', id: null }; let selected = new Set();
const CHECK = '<svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>';
function statusHTML(f) {
  if (f.status === 'done') return `<span class="dot" title="Done">${CHECK}</span>`;
  if (f.status === 'error') return `<span class="dot err" title="${esc(f.stage)}">!</span><span class="errtxt" title="${esc(f.stage)}"><b>Failed</b><small>${esc(f.stage || 'Unknown error')}</small></span>`;
  const PZ = '<svg viewBox="0 0 24 24"><path d="M9 6v12M15 6v12"/></svg>', PL = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
  if (f.status === 'paused') {
    const p = f.pausedPct ?? Math.round((f.resumeFrac || 0) * 100), live = busy === f.id && !f.held;
    return `<span class="mini paused"><b style="width:${p}%"></b></span><span>${live ? 'Pausing… finishing this step' : 'Paused' + (p ? ' at ' + p + '%' : '')}</span><button class="pz go" data-resume="${f.id}" title="Resume" aria-label="Resume">${PL}</button>`;
  }
  if (f.status === 'queued') return holding() ? 'Queued · waits for the paused file' : 'Queued';
  return `<span class="mini"><b style="width:${Math.round((f.frac || 0) * 100)}%"></b></span><span>${esc(f.stage || 'Working')}</span><button class="pz" data-pause="${f.id}" title="Pause" aria-label="Pause">${PZ}</button>`;
}
function render() {
  const q = $('#search').value.trim().toLowerCase();
  let list = files().filter(f => !view.folder || f.folder === view.folder);
  if (q) list = list.filter(f => f.name.toLowerCase().includes(q) || (f.segments || []).some(s => s.text.toLowerCase().includes(q)));
  const fo = mem.folders.get(view.folder);
  $('#viewTitle').textContent = fo ? fo.name : 'Recent files';
  $('#rows').innerHTML = list.map(f => `<tr class="row"><td><input type="checkbox" class="chk" data-sel="${f.id}" ${selected.has(f.id) ? 'checked' : ''} aria-label="Select"></td>
    <td class="name"><button data-open="${f.id}">${esc(f.name)}</button></td><td class="hide-sm">${esc(fmtDate(f.uploaded))}</td><td class="hide-sm">${f.duration ? fmtDur(f.duration) : ''}</td>
    <td><div class="st" data-st="${f.id}">${statusHTML(f)}</div></td>
    <td><button class="icon" data-menu="${f.id}" aria-label="File actions">⋯</button></td></tr>`).join('');
  $('#empty').classList.toggle('hidden', list.length > 0);
  $('#folderList').innerHTML = folders().map(x => `<button class="navitem ${view.folder === x.id ? 'on' : ''}" data-folder="${x.id}">▸ ${esc(x.name)}</button>`).join('');
  $$('.navitem[data-folder=""]').forEach(b => b.classList.toggle('on', !view.folder));
  selected = new Set([...selected].filter(id => mem.files.has(id)));
  $('#bulk').classList.toggle('on', selected.size > 0); $('#bulkN').textContent = selected.size + ' selected'; $('#mergeBtn').classList.toggle('hidden', selected.size < 2);
  $('#selAll').checked = list.length > 0 && list.every(f => selected.has(f.id));
}

// ---------- transcript view ----------
function groups(f) { // sections: new section on speaker change or after a long pause
  const out = []; const segs = f.segments || [];
  segs.forEach((s, i) => {
    const prev = out.at(-1);
    const newSec = !prev || (s.speaker && s.speaker !== prev.speaker && spk(f, s.speaker) !== spk(f, prev.speaker)) || (!s.speaker && s.start - segs[i - 1].end > 2.5 && prev.segs.length > 6);
    if (newSec) out.push({ speaker: s.speaker, start: s.start, segs: [] });
    out.at(-1).segs.push({ ...s, i });
  });
  return out;
}
function renderTranscript() {
  if (editing) return; // redrawing would throw away unsaved edits; it redraws when they are saved
  const f = mem.files.get(view.id); if (!f) return go('');
  $('#tvTitle').textContent = f.name;
  $('#tvMeta').textContent = fmtDate(f.uploaded) + (f.duration ? ' · ' + fmtDur(f.duration) : '') + ' · ' + MODES[f.mode] + (f.settings?.translate ? ' · translated to English' : '') + (f.engine && f.status === 'done' ? ' · ran on your ' + f.engine : '') + (f.mergedFrom ? ' · merged from ' + f.mergedFrom.length + ' parts' : '') + (f.tooBig ? ' · too long for the account copy, kept only on this device' : '');
  const g = groups(f);
  curHints = findHints(f.segments || []); const hintSet = new Set(curHints.map(h => h.i)); renderHints(f);
  $('#tvBody').innerHTML = (f.status !== 'done' && f.status !== 'error' ? `<p class="note">${esc(f.stage || 'Waiting in queue')}… text appears here as it is transcribed.</p>` : '') +
    (f.status === 'error' ? `<p class="warn">${esc(f.stage)}</p>` : '') + (f.note ? `<p class="warn">${esc(f.note)}</p>` : '') +
    g.map(sec => `<div class="sec">${sec.speaker ? `<h3><button class="spk${f.autoNames && f.autoNames[sec.speaker] ? ' auto' : ''}" data-spk="${sec.speaker}" title="${f.autoNames && f.autoNames[sec.speaker] ? 'Recognised by voice. Click to rename' : 'Rename this speaker'}">${esc(spk(f, sec.speaker))}</button></h3>` : ''}<p>${sec.segs.map(s => `<span class="ts" data-t="${s.start}">(${fmt(s.start)})</span> <span class="seg${hintSet.has(s.i) ? ' hint' : ''}" data-i="${s.i}" data-s="${s.start}" data-e="${s.end}">${esc(s.text)}</span>`).join(' ')}</p></div>`).join('');
  $('#tvBody').dir = rtlText((f.segments || []).map(s => s.text).join(' ').slice(0, 2000)) ? 'rtl' : 'ltr';
  $('#audioSize').textContent = f.audio ? (f.audio.size / 1e6).toFixed(1) + ' MB' : f.mode === 'live' ? 'No audio (live recording)' : f.mergedFrom ? 'Audio stays with the original parts' : 'Audio is on the device that transcribed it';
}
// ---------- exam hints: moments the lecturer flags (exam mentions, key points, lists, definitions, dates, framing questions) ----------
const HINTS = [
  { tag: 'Exam', re: /\b(exams?|final exam|finals|midterms?|quiz(?:zes)?|(?:on|for|in) the (?:test|final)|be (?:tested|asked) (?:on|about)|test you on|your grade|graded)\b/i },
  // "important" alone describes content ("an important country"); flag it only when the lecturer stresses it
  { tag: 'Key point', re: /\b((?:very|really|most|extremely|super|particularly|especially|so) important|(?:this|that|it)(?: is|['’]s) important|important (?:point|thing|idea|concept|question|lesson|to (?:know|remember|understand|note|notice|see))|crucial|essential|key (?:point|concept|idea|term|question|issue|factor)|main (?:point|idea|argument|thesis|reason)|the bottom line|pay attention|the point (?:is|here is)|i want to (?:indicate|emphasi[sz]e|stress|point out|underline|highlight)|(?<!\bI )remember (?:this|that)(?! when)|don'?t forget|make sure (?:you|that you)|you (?:need|have|must|should) (?:to )?(?:know|understand|remember)|write (?:this|that|it) down|keep (?:this |that )?in mind|in (?:summary|conclusion)|to sum (?:it )?up|the lesson (?:is|here))/i },
  { tag: 'List', re: /\b((?:two|three|four|five|six|several|main) (?:stages|types|kinds|reasons|factors|phases|periods|elements|principles|levels|categories|ways|aspects|pillars|schools|approaches|causes|features|theories|models|camps|blocs|options)|first of all|firstly|secondly|thirdly)\b/i },
  { tag: 'Definition', re: /\b(is defined as|the definition of|we define|we call (?:this|it|that)|what we (?:call|mean by)|is called|(?:is |are )?known as|refers to|^meaning|coined (?:the|this)|the (?:term|concept) of)\b/i },
  // a year only after a time word ("in 1648", "between 1914 and 1918") or as a decade ("the 1990s"), never a count ("in 2000 people")
  { tag: 'Date', re: /\b(?:(?:in|since|by|until|till|from|after|before|around|circa|during|between|year|early|late|mid)[\s-]+(?:the\s+)?(?:early\s+|late\s+|mid-?)?(?:1[5-9]\d\d|20\d\d)|(?:1[5-9]\d\d|20\d\d)s)\b(?!\s*(?:%|percent|people|persons|dollars|euros|shekels|pounds|soldiers|troops|votes|seats|members|students|times|years|km|kilometers|miles|words|pages)\b)/i },
  { tag: 'Question', re: /^(?:so,? )?(?:what is|what was|what are|what does|why did|why do|why is|why was|how did|how does|so what|so why|so how)\b[^?]*\?$/i },
];
function findHints(segs) {
  // only the main speaker's lines when speakers were recognised (skips students' answers)
  const words = {}; for (const s of segs) if (s.speaker) words[s.speaker] = (words[s.speaker] || 0) + s.text.split(/\s+/).length;
  const tot = Object.values(words).reduce((a, b) => a + b, 0), main = Object.entries(words).sort((a, b) => b[1] - a[1])[0];
  const only = main && main[1] / tot > 0.5 ? +main[0] : null;
  const out = [];
  segs.forEach((s, i) => {
    if (only && s.speaker && s.speaker !== only) return;
    for (const sent of s.text.split(/(?<=[.?!])\s+/)) {
      const h = HINTS.find(h => h.re.test(sent.trim())); if (h) { out.push({ i, t: s.start, tag: h.tag, text: sent.trim() }); break; }
    }
  });
  return out;
}
let curHints = [], hintFilter = '';
const HINT_CLASS = { 'Exam': 'exam', 'Key point': 'key', 'List': 'list', 'Definition': 'def', 'Date': 'date', 'Question': 'q' };
function renderHints(f) {
  const box = $('#hints');
  if (!f || !(f.segments || []).length) { box.classList.add('hidden'); return; }
  box.classList.remove('hidden');
  if (!curHints.length) { box.innerHTML = `<div class="hh"><b>Exam hints</b></div><p class="note">${f.status === 'done' ? 'No flagged moments found in this lecture.' : 'Looking for flagged moments as the text comes in…'}</p>`; return; }
  const counts = {}; curHints.forEach(h => counts[h.tag] = (counts[h.tag] || 0) + 1);
  if (hintFilter && !counts[hintFilter]) hintFilter = '';
  const shown = curHints.filter(h => !hintFilter || h.tag === hintFilter);
  box.innerHTML = `<div class="hh"><b>Exam hints</b><span class="note">${curHints.length} moment${curHints.length > 1 ? 's' : ''} worth reviewing</span><button class="btn ghost" data-act="copyHints">Copy</button></div>
    <div class="hchips"><button class="chip ${hintFilter ? '' : 'on'}" data-hf="">All ${curHints.length}</button>${Object.keys(HINT_CLASS).filter(t => counts[t]).map(t => `<button class="chip ${hintFilter === t ? 'on' : ''}" data-hf="${t}">${t} ${counts[t]}</button>`).join('')}</div>
    <div class="hlist">${shown.map(h => `<button class="hrow" data-hint="${h.i}" data-t="${h.t}"><span class="htime">${fmt(h.t)}</span><span class="tag tag-${HINT_CLASS[h.tag]}">${h.tag}</span><span class="htext">${esc(h.text)}</span></button>`).join('')}</div>`;
}
let audioURL = null;
function openFile(id) {
  const f = mem.files.get(id); if (!f) return;
  view.id = id; hintFilter = ''; $('#listView').classList.add('hidden'); $('#fileView').classList.remove('hidden');
  editing = false; $('#paper').classList.remove('editing'); $('#editBtn').textContent = 'Edit transcript';
  renderTranscript();
  if (audioURL) URL.revokeObjectURL(audioURL); audioURL = null;
  if (f.audio) { audioURL = URL.createObjectURL(f.audio); $('#audio').src = audioURL; $('#player').classList.remove('hidden'); $('#plTitle').textContent = f.name; }
  else { $('#audio').removeAttribute('src'); $('#player').classList.add('hidden'); }
  scrollTo(0, 0);
}
function go(hash) { if (location.hash.slice(1) !== hash) location.hash = hash; else route(); }
function route() {
  leaveEditing();
  const h = location.hash.slice(1);
  if (h.startsWith('f-') && mem.files.has(h.slice(2))) openFile(h.slice(2));
  else { view.id = null; $('#audio').pause(); $('#fileView').classList.add('hidden'); $('#player').classList.add('hidden'); $('#listView').classList.remove('hidden'); render(); }
}
addEventListener('hashchange', route);

// player
const A = $('#audio');
const PLAY = '<path d="M7 4v16l13-8z" fill="currentColor"/>', PAUSE = '<path d="M7 4h3v16H7zM14 4h3v16h-3z" fill="currentColor"/>';
$('#plPlay').onclick = () => { A.paused ? A.play().catch(() => toast('Press play again to start audio')) : A.pause(); };
A.onplay = () => $('#plIcon').innerHTML = PAUSE; A.onpause = () => $('#plIcon').innerHTML = PLAY;
$('#plSeek').oninput = (e) => { if (A.duration) A.currentTime = e.target.value / 1000 * A.duration; };
$('#plVol').oninput = (e) => A.volume = +e.target.value;
$('#plSpeed').onchange = (e) => A.playbackRate = +e.target.value;
let lastCur = null;
A.ontimeupdate = () => {
  const t = A.currentTime; $('#plTime').textContent = fmt(t) + ' / ' + fmt(A.duration);
  if (A.duration) $('#plSeek').value = t / A.duration * 1000;
  const cur = $$('#tvBody .seg').find(s => t >= +s.dataset.s && t < +s.dataset.e);
  if (cur !== lastCur) { lastCur?.classList.remove('cur'); cur?.classList.add('cur'); lastCur = cur; }
};
addEventListener('keydown', (e) => { if (view.id && e.code === 'Space' && !editing && !e.target.closest('input,select,textarea,button,dialog')) { e.preventDefault(); $('#plPlay').click(); } });

// edit transcript
let editing = false;
function saveEdits(f) { // copy what was typed back into the transcript
  $$('#tvBody .seg').forEach(s => { const seg = f.segments[+s.dataset.i]; if (seg) seg.text = s.textContent.trim(); });
  f.segments = f.segments.filter(s => s.text); put('files', strip(f));
}
function toggleEdit() {
  const f = mem.files.get(view.id); if (!f) return;
  // while it transcribes, new text redraws the page and would wipe what you typed
  if (!editing && f.status !== 'done' && f.status !== 'error') return toast('Wait until it finishes transcribing, then edit');
  editing = !editing; $('#paper').classList.toggle('editing', editing);
  $$('#tvBody .seg').forEach(s => s.contentEditable = editing ? 'true' : 'false');
  if (!editing) { saveEdits(f); renderTranscript(); toast('Transcript saved'); }
  $('#editBtn').textContent = editing ? 'Save edits' : 'Edit transcript';
}
function leaveEditing() { // going back or to another file while editing keeps the edits
  if (!editing) return;
  const f = mem.files.get(view.id); editing = false;
  $('#paper').classList.remove('editing'); $('#editBtn').textContent = 'Edit transcript';
  if (f) { saveEdits(f); toast('Edits saved'); }
}

// ---------- exports ----------
const pad = (n, l = 2) => String(n).padStart(l, '0');
const stamp = (s, sep) => { const ms = Math.round(s * 1000); return pad(Math.floor(ms / 3600000)) + ':' + pad(Math.floor(ms / 60000) % 60) + ':' + pad(Math.floor(ms / 1000) % 60) + sep + pad(ms % 1000, 3); };
function plainSections(f, withTs) { return groups(f).map(sec => (withTs ? '[' + fmt(sec.start) + '] ' : '') + (sec.speaker ? spk(f, sec.speaker) + '\n' : '') + sec.segs.map(s => s.text).join(' ')); }
const EXP = {
  txt: (f, ts) => f.name + '\n\n' + plainSections(f, ts).join('\n\n') + '\n',
  csv: (f) => 'start,end,speaker,text\n' + f.segments.map(s => [stamp(s.start, '.'), stamp(s.end, '.'), s.speaker ? spk(f, s.speaker) : '', '"' + s.text.replace(/"/g, '""') + '"'].join(',')).join('\n') + '\n',
  srt: (f) => f.segments.map((s, i) => `${i + 1}\n${stamp(s.start, ',')} --> ${stamp(s.end, ',')}\n${s.speaker ? '[' + spk(f, s.speaker) + '] ' : ''}${s.text}\n`).join('\n'),
  vtt: (f) => 'WEBVTT\n\n' + f.segments.map(s => `${stamp(s.start, '.')} --> ${stamp(s.end, '.')}\n${s.speaker ? '<v ' + spk(f, s.speaker) + '>' : ''}${s.text}\n`).join('\n'),
  docx: async (f, ts) => {
    const rtl = rtlText(f.segments.map(s => s.text).join(' '));
    const P = (t, b, size) => `<w:p>${rtl ? '<w:pPr><w:bidi/></w:pPr>' : ''}<w:r><w:rPr>${b ? '<w:b/>' : ''}${rtl ? '<w:rtl/>' : ''}<w:sz w:val="${size || 22}"/></w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;
    const body = P(f.name, true, 36) + groups(f).map(sec => (ts || sec.speaker ? P((ts ? '[' + fmt(sec.start) + '] ' : '') + (sec.speaker ? spk(f, sec.speaker) : ''), true) : '') + P(sec.segs.map(s => s.text).join(' '))).join('');
    const z = new JSZip();
    z.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
    z.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
    z.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr></w:body></w:document>`);
    return z.generateAsync({ type: 'blob' });
  },
  pdf: async (f, ts) => {
    const { jsPDF } = window.jspdf; const doc = new jsPDF({ unit: 'pt', format: 'a4' });
    const text = plainSections(f, ts).join('\n\n');
    if (/^[\x00-\xFF‘-”…]*$/.test(text + f.name)) { // Latin: real selectable text
      let y = 60; doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.text(f.name, 50, y); y += 30; doc.setFont('helvetica', 'normal'); doc.setFontSize(11);
      for (const line of doc.splitTextToSize(text, 495)) { if (y > 790) { doc.addPage(); y = 60; } doc.text(line, 50, y); y += 15; }
    } else { // other scripts (Hebrew, Russian, Chinese…): render pages with the browser's fonts
      const W = 1240, H = 1754, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d');
      const rtl = rtlText(text); const lines = [];
      g.font = '30px Manrope, Arial, sans-serif';
      for (const para of (f.name + '\n\n' + text).split('\n')) { let cur = ''; for (const w of para.split(' ')) { const t = cur ? cur + ' ' + w : w; if (g.measureText(t).width > W - 200 && cur) { lines.push(cur); cur = w; } else cur = t; } lines.push(cur); }
      const per = Math.floor((H - 200) / 44);
      for (let p = 0; p * per < lines.length; p++) {
        g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.fillStyle = '#111'; g.font = '30px Manrope, Arial, sans-serif'; g.direction = rtl ? 'rtl' : 'ltr'; g.textAlign = rtl ? 'right' : 'left';
        lines.slice(p * per, (p + 1) * per).forEach((l, i) => g.fillText(l, rtl ? W - 100 : 100, 120 + i * 44));
        if (p) doc.addPage(); doc.addImage(c.toDataURL('image/jpeg', 0.85), 'JPEG', 0, 0, 595.28, 841.89);
      }
    }
    return doc.output('blob');
  },
};
const safeName = (n) => n.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120) || 'transcript';
async function exportFiles(ids, fmts, ts) {
  const list = ids.map(id => mem.files.get(id)).filter(f => f && f.segments && f.segments.length);
  if (!list.length) return toast('Nothing transcribed to export yet');
  if (!fmts.length) return toast('Pick at least one format');
  const native = ['txt', 'csv', 'docx', 'pdf']; // SRT/VTT are not on the save allowlist, so they ship zipped
  if (list.length === 1 && fmts.length === 1 && native.includes(fmts[0])) return saveFile(safeName(list[0].name) + '.' + fmts[0], await EXP[fmts[0]](list[0], ts));
  const z = new JSZip();
  for (const f of list) for (const x of fmts) z.file(safeName(f.name) + '.' + x, await EXP[x](f, ts));
  saveFile(list.length === 1 ? safeName(list[0].name) + '.zip' : 'transcripts.zip', await z.generateAsync({ type: 'blob' }));
}
let exportIds = [];
function openExport(ids) {
  exportIds = ids; $('#expTitle').firstChild.textContent = `Export ${ids.length} transcript${ids.length > 1 ? 's' : ''}`;
  $('#expFormats').innerHTML = ['pdf', 'docx', 'txt', 'csv', 'srt', 'vtt'].map(x => `<label class="opt"><input type="checkbox" class="chk" value="${x}"> Export as ${x.toUpperCase()}</label>`).join('');
  $('#dExport').showModal();
}

// ---------- dialogs ----------
function ask(title, value, cb) { $('#inTitle').firstChild.textContent = title; $('#inVal').value = value || ''; $('#inForm').onsubmit = (e) => { e.preventDefault(); const v = $('#inVal').value.trim(); if (v) { cb(v); $('#dInput').close(); } }; $('#dInput').showModal(); $('#inVal').select(); }
function confirmDel(text, cb) { $('#cfText').textContent = text; $('#cfOk').onclick = () => { $('#dConfirm').close(); cb(); }; $('#dConfirm').showModal(); }
function moveTo(ids) {
  $('#moveList').innerHTML = [`<button class="navitem" data-mv="">Recent files (no folder)</button>`, ...folders().map(x => `<button class="navitem" data-mv="${x.id}">▸ ${esc(x.name)}</button>`)].join('') || '<p class="note">No folders yet.</p>';
  $('#moveList').onclick = (e) => { const b = e.target.closest('[data-mv]'); if (!b) return; ids.forEach(id => { const f = mem.files.get(id); f.folder = b.dataset.mv; put('files', strip(f)); }); $('#dMove').close(); toast('Moved'); render(); };
  $('#dMove').showModal();
}
function info(title, html) { $('#infoTitle').firstChild.textContent = title; $('#infoBody').innerHTML = html; if (!$('#dInfo').open) $('#dInfo').showModal(); }
function deleteFiles(ids) { confirmDel(`Delete ${ids.length > 1 ? ids.length + ' files' : '“' + mem.files.get(ids[0]).name + '”'}? This can't be undone.`, () => { ids.forEach(id => { del('files', id); selected.delete(id); const qi = queue.indexOf(id); if (qi >= 0) queue.splice(qi, 1); }); if (busy && ids.includes(busy)) { try { worker && worker.terminate(); } catch {} worker = null; next(); } else if (!busy) next(); if (ids.includes(view.id)) go(''); else render(); setTimeout(storage.update, 500); }); }

// row menu
function rowMenu(id, anchor) {
  closeMenu(); const f = mem.files.get(id);
  const m = document.createElement('div'); m.className = 'menu';
  m.innerHTML = `<button data-m="open">Open transcript</button><button data-m="export">Export transcript</button><button data-m="share">Copy text</button>${f.audio ? `<button data-m="audio">Download audio<small>${(f.audio.size / 1e6).toFixed(1)} MB</small></button>` : ''}${f.status === 'working' || f.status === 'queued' ? '<button data-m="pause">Pause transcribing</button>' : ''}${f.status === 'paused' ? '<button data-m="resume">Resume transcribing</button>' : ''}<button data-m="move">Move to folder</button>${f.audio ? `<button data-m="retry">${f.status === 'error' ? 'Retry transcription' : 'Transcribe again'}</button>` : ''}<button data-m="rename">Rename file</button><button data-m="delete">Delete file</button>`;
  document.body.append(m);
  const r = anchor.getBoundingClientRect(); m.style.top = Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8) + 'px'; m.style.left = Math.max(8, r.right - m.offsetWidth) + 'px';
  m.onclick = (e) => { const a = e.target.closest('[data-m]')?.dataset.m; if (!a) return; closeMenu(); fileAction(a, id); };
}
function closeMenu() { $$('.menu').forEach(m => m.remove()); }
addEventListener('click', (e) => { if (!e.target.closest('.menu,[data-menu]')) closeMenu(); });
function fileAction(a, id) {
  const f = mem.files.get(id); if (!f) return;
  if (a === 'open') go('f-' + id);
  if (a === 'export') openExport([id]);
  if (a === 'share') f.segments?.length ? copy(EXP.txt(f, false)) : toast('Nothing transcribed yet');
  if (a === 'audio' && f.audio) { const ext = (f.name.match(/\.(mp4|webm|mov)$/i) || [])[1]; if (ext) saveFile(safeName(f.name), f.audio); else { const z = new JSZip(); z.file(safeName(f.fileName || f.name), f.audio); z.generateAsync({ type: 'blob' }).then(b => saveFile(safeName(f.name) + ' audio.zip', b)); } }
  if (a === 'move') moveTo([id]);
  if (a === 'pause') return pauseFile(id);
  if (a === 'resume') return resumeFile(id);
  if (a === 'retry') { if (!f.audio) return toast('No audio kept for this file'); f.status = 'queued'; f.stage = ''; f.note = ''; f.segments = []; f.resumeAt = 0; f.resumeFrac = 0; f.speakerNames = {}; f.autoNames = null; f.mode = 'distil'; f.settings = { ...f.settings, language: 'english', translate: false }; put('files', strip(f)); enqueue(id); render(); }
  if (a === 'rename') ask('Rename file', f.name, v => { f.name = v; put('files', strip(f)); render(); if (view.id === id) renderTranscript(); });
  if (a === 'delete') deleteFiles([id]);
}



// ---------- remembered voices: per course folder, so a lecturer is named automatically in every lecture ----------
const VOICE_MATCH = 0.75, VOICE_MARGIN = 0.05; // tested: same person in another session 0.85-0.97, different people at most 0.71
function autoName(f) { // name speakers that sound like a voice this folder already knows; never overrides a name you typed
  const fo = mem.folders.get(f.folder); if (!fo || !(fo.voices || []).length || !f.voices) return false;
  const known = fo.voices.map(x => ({ name: x.name, c: vMean(x.prints.map(p => p.v)) })).filter(x => x.c);
  if (!known.length) return false;
  let changed = false;
  for (const [k, s] of Object.entries(f.voices)) {
    if (f.speakerNames && f.speakerNames[k]) continue;
    const v = vDec(s), sims = known.map(x => ({ name: x.name, sim: vDot(v, x.c) })).sort((a, b) => b.sim - a.sim);
    if (sims[0].sim < VOICE_MATCH || (sims[1] && sims[0].sim - sims[1].sim < VOICE_MARGIN)) continue;
    f.speakerNames = { ...(f.speakerNames || {}), [k]: sims[0].name }; f.autoNames = { ...(f.autoNames || {}), [k]: 1 }; changed = true;
  }
  return changed;
}
function learnVoice(f, n, name) { // returns how many other lectures in the folder got the name too
  const fo = mem.folders.get(f.folder); if (!fo || !f.voices || !f.voices[n]) return 0;
  const voices = (fo.voices || []).map(x => ({ ...x, prints: x.prints.filter(p => !(p.file === f.id && +p.spk === +n)) })); // forget this speaker's old guess
  if (name) {
    let vo = voices.find(x => x.name.toLowerCase() === name.toLowerCase());
    if (!vo) voices.push(vo = { name, prints: [] });
    vo.name = name; vo.prints = [...vo.prints, { file: f.id, spk: +n, v: f.voices[n] }].slice(-6);
  }
  fo.voices = voices.filter(x => x.prints.length); put('folders', fo);
  let more = 0;
  if (name) for (const g of files()) if (g.id !== f.id && g.folder === f.folder && g.status === 'done' && autoName(g)) { put('files', strip(g)); more++; }
  return more;
}
function renameSpeaker(f, n) {
  ask('Rename speaker', spk(f, n), v => {
    const reset = v.toLowerCase() === ('speaker ' + n).toLowerCase();
    const names = { ...(f.speakerNames || {}) }; if (reset) delete names[n]; else names[n] = v;
    f.speakerNames = names; if (f.autoNames) { f.autoNames = { ...f.autoNames }; delete f.autoNames[n]; }
    put('files', strip(f));
    const fo = mem.folders.get(f.folder), more = learnVoice(f, n, reset ? '' : v);
    renderTranscript(); render();
    toast(reset ? 'Name removed' : !fo ? 'Renamed in this transcript' : !f.voices ? 'Renamed. Transcribe again to let Murmur learn this voice' : more ? `Renamed. Also named in ${more} other lecture${more > 1 ? 's' : ''} in this folder` : 'Renamed. Murmur will recognise this voice in this folder');
  });
}

// ---------- merge parts into one transcript ----------
let mergeIds = [];
function openMerge(ids) {
  const list = ids.map(id => mem.files.get(id)).filter(Boolean);
  if (list.length < 2) return toast('Select at least two files to merge');
  if (list.some(f => f.status !== 'done' || !(f.segments || []).length)) return toast('Only finished transcripts can be merged');
  mergeIds = list.sort((a, b) => a.uploaded - b.uploaded).map(f => f.id);
  const words = list.map(f => f.name);
  let pre = words[0]; for (const w of words) while (!w.startsWith(pre)) pre = pre.slice(0, -1);
  $('#mergeName').value = (pre.replace(/[\s(\-–,_]+$/, '').replace(/[\s(\-–,_]*\b(part|pt|p)$/i, '').trim() || list[0].name) + ' (full)';
  drawMerge(); $('#dMerge').showModal();
}
function drawMerge() {
  $('#mergeList').innerHTML = mergeIds.map((id, k) => { const f = mem.files.get(id); return `<div class="mrow"><span class="mnum">${k + 1}</span><span class="mname">${esc(f.name)}<small>${fmtDur(f.duration)}</small></span><button class="icon" data-mv-up="${k}" aria-label="Move up" ${k ? '' : 'disabled'}><svg viewBox="0 0 24 24"><path d="m6 15 6-6 6 6"/></svg></button><button class="icon" data-mv-down="${k}" aria-label="Move down" ${k < mergeIds.length - 1 ? '' : 'disabled'}><svg viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></svg></button></div>`; }).join('');
}
function doMerge() {
  const parts = mergeIds.map(id => mem.files.get(id)).filter(Boolean); if (parts.length < 2) return;
  let offset = 0, nextSpk = 2; const segments = [], names = {}, voices = {};
  for (const f of parts) {
    const words = {}; for (const s of f.segments) if (s.speaker) words[s.speaker] = (words[s.speaker] || 0) + s.text.split(/\s+/).length;
    const main = +(Object.entries(words).sort((a, b) => b[1] - a[1])[0] || [0])[0];
    const map = {}; // the main voice of every part is the same person (the lecturer); other voices get their own numbers
    for (const sp of Object.keys(words).map(Number)) { map[sp] = sp === main ? 1 : nextSpk++; const nm = f.speakerNames && f.speakerNames[sp]; if (nm && !names[map[sp]]) names[map[sp]] = nm; if (f.voices && f.voices[sp] && !voices[map[sp]]) voices[map[sp]] = f.voices[sp]; }
    for (const s of f.segments) segments.push({ start: s.start + offset, end: s.end + offset, text: s.text, ...(s.speaker ? { speaker: map[s.speaker] } : {}) });
    offset += Math.max(f.duration || 0, f.segments.at(-1)?.end || 0);
  }
  const id = uid(), first = parts[0];
  put('files', { id, name: $('#mergeName').value.trim() || first.name + ' (full)', fileName: '', uploaded: Date.now(), duration: offset, mode: 'distil', status: 'done', folder: first.folder || '', audio: null, segments, settings: first.settings || {}, speakerNames: names, voices: Object.keys(voices).length ? voices : null, mergedFrom: parts.map(f => f.name) });
  $('#dMerge').close(); selected.clear(); render(); toast('Merged. The original parts are kept.'); go('f-' + id);
}

// ---------- upload / transcribe ----------
let picked = []; const mode = 'distil'; // the one engine (older files may say cheetah/dolphin/whale)
const OKEXT = /\.(mp3|m4a|wav|ogg|flac|aac|opus|wma|amr|mp4|m4b|webm|ogv|mov|mkv|m4v|3gp|mpeg|mpga|caf)$/i;
function pick(list) {
  const ok = [...list].filter(f => /^(audio|video)\//.test(f.type) || OKEXT.test(f.name));
  if (!ok.length) return toast('That is not an audio or video file');
  picked = ok;
  const mb = ok.reduce((a, f) => a + f.size, 0) / 1e6;
  $('#pickedName').textContent = ok.length === 1 ? ok[0].name + ' · ' + mb.toFixed(1) + ' MB' : ok.length + ' files · ' + mb.toFixed(1) + ' MB';
}
const drop = $('#drop');
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); pick(e.dataTransfer.files); };
$('#fileIn').onchange = (e) => pick(e.target.files);
$('#optSpk').onchange = (e) => { $('#spkBox').classList.toggle('hidden', !e.target.checked); saveSettings(); };
['#spkN', '#optRestore'].forEach(sel => $(sel).addEventListener('change', saveSettings));
let globalVocab = '';
function saveSettings() { try { localStorage.setItem('murmur-settings', JSON.stringify({ spk: $('#optSpk').checked, spkN: $('#spkN').value, restore: $('#optRestore').checked, vocab: globalVocab })); } catch {} }
// course terms belong to the open folder (one list per course); outside folders there is one shared list
$('#vocab').addEventListener('input', () => {
  const fo = mem.folders.get(view.folder), v = $('#vocab').value;
  if (fo) { fo.vocab = v; put('folders', fo); } else { globalVocab = v; saveSettings(); }
});
function loadVocab() {
  const fo = mem.folders.get(view.folder);
  $('#vocab').value = fo ? (fo.vocab || '') : globalVocab;
  $('#vocabLab').textContent = fo ? `Course terms for “${fo.name}”` : 'Course terms and names (optional)';
}
try {
  const st = JSON.parse(localStorage.getItem('murmur-settings') || 'null');
  if (st) {
    $('#optSpk').checked = !!st.spk; $('#spkBox').classList.toggle('hidden', !st.spk);
    if (st.spkN) $('#spkN').value = st.spkN; $('#optRestore').checked = !!st.restore; globalVocab = st.vocab || '';
  }
} catch {}
// also allow dropping files anywhere on the list view
addEventListener('dragover', (e) => { if (!view.id && e.dataTransfer?.types?.includes('Files')) e.preventDefault(); });
addEventListener('drop', (e) => { if (view.id || e.target.closest('#drop')) return; if (e.dataTransfer?.files?.length) { e.preventDefault(); openUpload(); pick(e.dataTransfer.files); } });

function openUpload() { picked = []; $('#pickedName').textContent = ''; $('#fileIn').value = ''; loadVocab(); $('#dUpload').showModal(); }
function startTranscribe() {
  if (!picked.length) return toast('Choose a file first');
  storage.protect();
  const settings = { restore: $('#optRestore').checked, vocab: $('#vocab').value.trim(), speakers: { enabled: $('#optSpk').checked, n: $('#spkN').value === 'auto' ? 'auto' : +$('#spkN').value } };
  picked.forEach((file, k) => {
    const id = uid();
    put('files', { id, name: file.name.replace(/\.[^.]+$/, ''), fileName: file.name, uploaded: Date.now() + k, duration: 0, mode, status: 'queued', folder: view.folder, audio: file, segments: [], settings });
    enqueue(id);
  });
  $('#dUpload').close(); render();
}

// ---------- record (live dictation) ----------
let rec = { text: '', on: false, paused: false, start: 0, segs: [] };
function recUI(state) { const s = $('#recState'); s.classList.toggle('on', state === 'listening'); s.lastElementChild.textContent = state === 'listening' ? 'Recording' : rec.paused ? 'Paused' : 'Not recording'; $('#recPause').textContent = rec.paused || state !== 'listening' ? '▶ Resume recording' : '❚❚ Pause recording'; }
async function openRecord() {
  rec = { text: '', on: false, paused: false, start: Date.now(), segs: [] };
  $('#liveFinal').textContent = ''; $('#livePart').textContent = 'Speak and your words appear here…'; $('#recMsg').classList.add('hidden');
  $('#dRecord').showModal();
  const d = cap.dictation;
  if (!d) { $('#recMsg').textContent = 'Live recording needs microphone access through Claude, which is only offered in Chrome when the page is open on claude.ai. You can still record with your phone or voice memo app and upload the file.'; $('#recMsg').classList.remove('hidden'); recUI('idle'); return; }
  if (!rec.bound) {
    d.onPartial(({ text }) => $('#livePart').textContent = text);
    d.onFinal(({ text }) => { const t = (Date.now() - rec.start) / 1000; rec.segs.push({ start: rec.segs.at(-1)?.end ?? 0, end: t, text: text.trim() }); $('#liveFinal').textContent = rec.segs.map(s => s.text).join(' '); $('#livePart').textContent = ''; $('#liveBox').scrollTop = 1e6; });
    d.onState(({ state }) => recUI(state)); rec.bound = true;
  }
  try { await d.start(); rec.on = true; } catch (e) { $('#recMsg').textContent = e && e.code === 'not_granted' ? 'Microphone permission was declined.' : 'Could not start recording (' + (e?.code || e?.message || e) + ').'; $('#recMsg').classList.remove('hidden'); }
}
async function recPause() {
  const d = cap.dictation; if (!d) return;
  if (rec.paused || !rec.on) { rec.paused = false; d.start().then(() => rec.on = true).catch(() => {}); }
  else { rec.paused = true; await d.stop().catch(() => {}); rec.on = false; recUI('idle'); }
}
async function recSave() {
  const d = cap.dictation; if (d && rec.on) await d.stop().catch(() => {});
  rec.on = false;
  if (!rec.segs.length) { toast('Nothing recorded yet'); return; }
  storage.protect();
  const id = uid(), dur = rec.segs.at(-1).end;
  put('files', { id, name: 'Recording ' + new Date().toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }), uploaded: Date.now(), duration: dur, mode: 'live', status: 'done', folder: view.folder, audio: null, segments: rec.segs, settings: { language: 'auto' } });
  $('#dRecord').close(); render();
}
$('#dRecord').addEventListener('close', () => { if (rec.on && cap.dictation) cap.dictation.stop().catch(() => {}); rec.on = false; });

// ---------- Claude: summarize / translate ----------
let aiMode = 'sum', aiAbort = null;
function openAI(m) {
  if (!cap.sample) return info('Not available here', '<p>Summaries and translation ask Claude, which is only available when this page is open on claude.ai.</p>');
  const f = mem.files.get(view.id); if (!f?.segments?.length) return toast('Nothing transcribed yet');
  aiMode = m; $('#aiTitle').firstChild.textContent = m === 'sum' ? 'Summarize and chat' : 'Translate';
  $('#aiLangRow').classList.toggle('hidden', m !== 'tr'); $('#aiAskRow').classList.toggle('hidden', m !== 'sum');
  $('#aiRun').textContent = m === 'sum' ? 'Summarize' : 'Translate'; $('#aiOut').classList.add('hidden'); $('#aiCopy').classList.add('hidden'); $('#aiQ').value = '';
  $('#dAI').showModal();
}
async function aiRun() {
  const f = mem.files.get(view.id); const text = plainSections(f, true).join('\n\n').slice(0, 150000);
  const q = $('#aiQ').value.trim();
  const prompt = aiMode === 'sum'
    ? (q ? `Answer this question using only the transcript below. Say if the transcript does not cover it. Cite timestamps like (12:30).\nQuestion: ${q}` : 'Summarize the transcript below for a student revising for an exam: a 2-sentence overview, then the main points as short bullets with timestamps like (12:30), then key terms. Plain text, no markdown headers.') + '\n\nTRANSCRIPT:\n' + text
    : `Translate the transcript below into ${$('#aiLang').value}. Keep the [timestamps] and speaker labels exactly as they are. Output only the translation.\n\nTRANSCRIPT:\n${text}`;
  aiAbort?.abort(); aiAbort = new AbortController();
  const out = $('#aiOut'); out.classList.remove('hidden'); out.textContent = 'Thinking…'; $('#aiRun').disabled = true;
  try { const r = await cap.sample(prompt, { signal: aiAbort.signal, cache: false, onText: ({ text }) => out.textContent = text }); out.textContent = r.text; $('#aiCopy').classList.remove('hidden'); }
  catch (e) { out.textContent = e?.code === 'not_granted' ? 'Claude access was declined.' : e?.code === 'rate_limited' ? 'Too many requests, wait a minute and try again.' : 'Failed: ' + (e?.message || e?.code || e); }
  $('#aiRun').disabled = false;
}

// ---------- global clicks ----------
document.addEventListener('click', (e) => {
  const t = e.target;
  if (t.closest('[data-close]')) return t.closest('dialog').close();
  const open = t.closest('[data-open]'); if (open) return go('f-' + open.dataset.open);
  const menu = t.closest('[data-menu]'); if (menu) return rowMenu(menu.dataset.menu, menu);
  const fo = t.closest('[data-folder]'); if (fo) { view.folder = fo.dataset.folder; selected.clear(); return render(); }
  const pzb = t.closest('[data-pause]'), rsb = t.closest('[data-resume]');
  if (pzb) { e.stopPropagation(); pauseFile(pzb.dataset.pause); return; }
  if (rsb) { e.stopPropagation(); resumeFile(rsb.dataset.resume); return; }
  const sp = t.closest('[data-spk]'); if (sp) { renameSpeaker(mem.files.get(view.id), +sp.dataset.spk); return; }
  const hf = t.closest('[data-hf]'); if (hf) { hintFilter = hf.dataset.hf; renderHints(mem.files.get(view.id)); return; }
  const mu = t.closest('[data-mv-up]'), md = t.closest('[data-mv-down]');
  if (mu || md) { const k = +(mu ? mu.dataset.mvUp : md.dataset.mvDown), j = mu ? k - 1 : k + 1; [mergeIds[k], mergeIds[j]] = [mergeIds[j], mergeIds[k]]; drawMerge(); return; }
  const hr = t.closest('[data-hint]'); if (hr) { const seg = document.querySelector(`#tvBody .seg[data-i="${hr.dataset.hint}"]`); seg?.scrollIntoView({ block: 'center' }); if (A.src) { A.currentTime = +hr.dataset.t; A.play().catch(() => {}); } return; }
  const ts = t.closest('.ts'); if (ts && !editing) { A.currentTime = +ts.dataset.t; A.play().catch(() => {}); return; }
  const ex = t.closest('[data-exp]'); if (ex) return exportFiles([view.id], [ex.dataset.exp], false);
  const act = t.closest('[data-act]')?.dataset.act; if (!act) return;
  const A2 = {
    upload: openUpload, browse: () => $('#fileIn').click(), startTranscribe, record: openRecord, recPause, recSave,
    moreSettings: () => { const h = $('#moreBox').classList.toggle('hidden'); $('#moreBtn').textContent = 'Speaker recognition & more settings ' + (h ? '▾' : '▴'); },
    search: () => { const s = $('#search'); s.classList.toggle('on'); if (s.classList.contains('on')) s.focus(); else { s.value = ''; render(); } },
    newFolder: () => ask('New folder', '', v => { const id = uid(); put('folders', { id, name: v }); view.folder = id; render(); }),
    faq: () => info('How it works', '<p><b>Where does transcription happen?</b> On this device. Audio never leaves your browser.</p><p><b>Engine.</b> Distil-Whisper Small, an English model trained to match Whisper Large. It runs on your graphics chip when the browser allows it.</p><p><b>What it does for accuracy.</b> Finds the speech first and skips silence (stops made-up lines like “Thank you for watching”), cuts the audio at real pauses, uses your course terms as spelling hints, keeps timestamps in order, and re-runs any chunk that comes out skipped or looping.</p><p><b>Speakers.</b> A voice-fingerprint model groups the speech into speakers. Detect automatically works well for a lecture with questions; picking the exact number is more reliable.</p><p><b>Course terms.</b> Each folder keeps its own list. Put the most important first, up to about 40. For Hebrew terms write <b>Knesset = כנסת</b> (or just the Hebrew): the spelling is fixed and the Hebrew is added after the first mention.</p><p><b>Length.</b> No limit. A 90-minute lecture needs about 1 GB of memory while it is processed.</p><p><b>Speaker names.</b> Click a speaker label to rename it. Inside a folder, Murmur remembers that voice and names it in the folder’s other lectures, and in new ones when it sounds close enough. A different room or mic can stop it matching: rename once more and it learns.</p><p><b>Merge.</b> Select two or more finished transcripts and press Merge to join recording parts into one transcript with running timestamps.</p><p><b>Storage.</b> Audio stays in this browser. Transcripts and folders are also saved privately to your Claude account when this page is open on claude.ai, so they survive clearing site data and show up on your other devices (without the audio). Murmur asks the browser not to clear its files on its own, and the sidebar shows how much space they use; if the disk fills up you get a warning instead of a silent failure.</p>'),
    bulkExport: () => openExport([...selected]), bulkMove: () => moveTo([...selected]), bulkDelete: () => deleteFiles([...selected]), bulkMerge: () => openMerge([...selected]), doMerge,
    doExport: () => { exportFiles(exportIds, $$('#expFormats input:checked').map(i => i.value), $('#expTs').checked); $('#dExport').close(); },
    back: () => go(''), advExport: () => openExport([view.id]),
    toggleTs: () => { const c = $('#showTs'); c.checked = !c.checked; $('#tvBody').classList.toggle('hide-ts', !c.checked); },
    summarize: () => openAI('sum'), translate: () => openAI('tr'), aiRun, aiCopy: () => copy($('#aiOut').textContent),
    share: () => fileAction('share', view.id), edit: toggleEdit, dlAudio: () => fileAction('audio', view.id), rename: () => fileAction('rename', view.id), delete: () => fileAction('delete', view.id),
    copyHints: () => { const f = mem.files.get(view.id); copy('Exam hints: ' + (f?.name || '') + '\n' + curHints.map(h => `[${fmt(h.t)}] ${h.tag}: ${h.text}`).join('\n')); },
    copyTa: () => { $('#copyTa').select(); copy($('#copyTa').value); },
  };
  A2[act]?.();
});
document.addEventListener('change', (e) => {
  if (e.target.dataset.sel) { e.target.checked ? selected.add(e.target.dataset.sel) : selected.delete(e.target.dataset.sel); render(); }
  if (e.target.id === 'selAll') { const q = $('#search').value.trim().toLowerCase(); files().filter(f => (!view.folder || f.folder === view.folder) && (!q || f.name.toLowerCase().includes(q))).forEach(f => e.target.checked ? selected.add(f.id) : selected.delete(f.id)); render(); }
});
$('#search').oninput = render;
addEventListener('beforeunload', (e) => { if (busy || queue.length) { e.preventDefault(); e.returnValue = ''; } });

// ---------- start ----------
render();
loadAll().then(() => {
  // anything left mid-transcription when the page closed gets re-queued
  for (const f of files()) if (f.status === 'queued' || f.status === 'working') { f.status = 'queued'; if (!(f.resumeAt > 0)) f.segments = []; enqueue(f.id); } // picks up where it stopped
  route();
  cloud.start();
  storage.update();
});
}
