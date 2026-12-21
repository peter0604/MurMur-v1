// End-to-end test: transcribe real audio in headless Chromium and dump the results.
// Usage: node test/e2e.js <siteDir> <out.json> [options] [audio files...]
// Options: --speakers  --seed-old-models  --vocab="terms"  --job='{"noPrev":false}' (merged into each job sent to the worker)
//          --profile=name (separate browser profile, so runs can go in parallel)  --timeout-min=N
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');

const [siteDir, outFile, ...rest] = process.argv.slice(2);
const speakers = rest.includes('--speakers'), seedOld = rest.includes('--seed-old-models');
const opt = (k, d) => { const a = rest.find(x => x.startsWith('--' + k + '=')); return a ? a.slice(k.length + 3) : d; };
const vocab = opt('vocab', null), job = JSON.parse(opt('job', '{}')), profile = opt('profile', '.profile'), timeoutMin = +opt('timeout-min', 30);
const audio = rest.filter(x => !x.startsWith('--'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.txt': 'text/plain' };

const server = http.createServer((req, res) => {
  const p = path.join(siteDir, decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(p, (err, data) => {
    if (err) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' }); res.end(data);
  });
});

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = `http://localhost:${server.address().port}/index.html`;
  // a persistent profile keeps the model cache between runs
  const ctx = await chromium.launchPersistentContext(path.join(__dirname, profile), { headless: true });
  const page = ctx.pages()[0] || await ctx.newPage();
  const logs = [];
  page.on('console', m => logs.push(m.type() + ': ' + m.text()));
  page.on('pageerror', e => logs.push('PAGEERROR: ' + e.message));
  await page.goto(url);
  // start clean: no files from earlier runs
  await page.evaluate(() => new Promise(r => { const q = indexedDB.deleteDatabase('murmur'); q.onsuccess = q.onerror = q.onblocked = r; }));
  if (seedOld) await page.evaluate(() => new Promise(r => { // stale model files like older versions left behind
    const q = indexedDB.open('murmur-models', 1); q.onupgradeneeded = () => q.result.createObjectStore('f');
    q.onsuccess = () => { const t = q.result.transaction('f', 'readwrite'), st = t.objectStore('f'), big = new Blob([new Uint8Array(3e6)]);
      st.put(big, 'v2onnx-community/whisper-base/onnx/decoder_model_merged_quantized.onnx'); st.put(big, 'v1onnx-community/distil-small.en/onnx/encoder_model_q4.onnx');
      st.put(new Blob(['{}']), 'v2cfg:onnx-community/whisper-tiny/config.json'); t.oncomplete = () => { q.result.close(); r(); }; };
  }));
  await page.addInitScript(() => { window.__toasts = []; addEventListener('DOMContentLoaded', () => new MutationObserver(() => { const t = document.querySelector('#toast'); if (t && t.classList.contains('on')) window.__toasts.push(t.textContent); }).observe(document.querySelector('#toast'), { attributes: true, childList: true })); });
  await page.addInitScript(() => { // keep the worker's debug messages (sent when a job has debug: true)
    window.__wdbg = []; const W = window.Worker;
    window.Worker = function (...a) { const w = new W(...a); w.addEventListener('message', (e) => { if (e.data && e.data.type === 'debug') window.__wdbg.push(e.data); }); return w; };
    window.Worker.prototype = W.prototype;
  });
  if (Object.keys(job).length) await page.addInitScript((extra) => { // test knobs: add fields to each transcription job
    const send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, t) { if (m && m.audio) m = { ...m, ...extra }; return send.call(this, m, t); };
  }, job);
  await page.reload();
  await page.click('[data-act=upload]');
  if (vocab !== null) await page.fill('#vocab', vocab);
  await page.setInputFiles('#fileIn', audio);
  await page.click('#moreBtn'); if ((await page.isChecked('#optSpk')) !== speakers) await page.click('label.opt:has(#optSpk)');
  const t0 = Date.now();
  await page.click('#goBtn');
  await page.waitForFunction((n) => document.querySelectorAll('#rows .dot').length >= n, audio.length, { timeout: timeoutMin * 60 * 1000, polling: 2000 });
  const secs = (Date.now() - t0) / 1000;
  const files = await page.evaluate(() => new Promise(r => {
    const q = indexedDB.open('murmur'); q.onsuccess = () => {
      const g = q.result.transaction('files').objectStore('files').getAll();
      g.onsuccess = () => r(g.result.map(f => ({ name: f.name, status: f.status, stage: f.stage || '', duration: f.duration, engine: f.engine, note: f.note || '', segments: (f.segments || []).map(s => ({ start: +s.start.toFixed(2), end: +s.end.toFixed(2), speaker: s.speaker || 0, text: s.text })) })).sort((a, b) => a.name.localeCompare(b.name)));
    };
  }));
  const cacheKeys = await page.evaluate(() => new Promise(r => { const q = indexedDB.open('murmur-models'); q.onsuccess = () => { const g = q.result.transaction('f').objectStore('f').getAllKeys(); g.onsuccess = () => r(g.result); }; q.onerror = () => r([]); }));
  const toasts = await page.evaluate(() => window.__toasts || []);
  const debug = await page.evaluate(() => window.__wdbg || []);
  const storeLine = await page.textContent('#storeState').catch(() => '');
  fs.writeFileSync(outFile, JSON.stringify({ secs, speakers, vocab, job, debug, files, cacheKeys, toasts, storeLine, logs }, null, 1));
  console.log('model cache keys:', cacheKeys.length, cacheKeys.filter(k => !/distil-small|pyannote|wespeaker/.test(k) || k.startsWith('v1')));
  console.log('toasts:', [...new Set(toasts)].join(' | '), '\nstorage line:', storeLine);
  for (const f of files) console.log(`${f.name}: ${f.status} ${f.stage} | ${f.segments.length} segments, speakers ${[...new Set(f.segments.map(s => s.speaker))].join(',')}\n  ${f.segments.map(s => s.text).join(' ').slice(0, 300)}`);
  console.log(`took ${secs.toFixed(0)} s; console errors: ${logs.filter(l => /error/i.test(l)).length}`);
  await ctx.close(); server.close();
})().catch(e => { console.error(e); process.exit(1); });
