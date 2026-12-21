// UI tests that need no speech model: storage-full warning, edit protection, old settings, long transcripts.
// Usage: node test/ui.test.js <siteDir> <audio file for the storage test>
const { chromium } = require('playwright');
const http = require('http'), fs = require('fs'), path = require('path');
const [siteDir, audioFile] = process.argv.slice(2);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.txt': 'text/plain' };
const server = http.createServer((req, res) => {
  const p = path.join(siteDir, decodeURIComponent(req.url.split('?')[0]));
  fs.readFile(p, (err, data) => { if (err) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': TYPES[path.extname(p)] || 'application/octet-stream' }); res.end(data); });
});
let pass = 0, fail = 0;
const check = (ok, name, detail = '') => { ok ? pass++ : fail++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  (' + detail + ')' : ''}`); };
const watchToasts = () => { window.__toasts = []; addEventListener('DOMContentLoaded', () => new MutationObserver(() => { const t = document.querySelector('#toast'); if (t.classList.contains('on')) window.__toasts.push(t.textContent); }).observe(document.querySelector('#toast'), { attributes: true, childList: true })); };
const seedFiles = (list) => new Promise(r => { // write transcripts straight into the app's database
  const q = indexedDB.open('murmur', 1);
  q.onupgradeneeded = () => { q.result.createObjectStore('files', { keyPath: 'id' }); q.result.createObjectStore('folders', { keyPath: 'id' }); };
  q.onsuccess = () => { const t = q.result.transaction('files', 'readwrite'); list.forEach(f => t.objectStore('files').put(f)); t.oncomplete = () => { q.result.close(); r(); }; };
});
const readFile = (id) => new Promise(r => { const q = indexedDB.open('murmur'); q.onsuccess = () => { const g = q.result.transaction('files').objectStore('files').get(id); g.onsuccess = () => r(g.result); }; });
const segs = (texts) => texts.map((text, i) => ({ start: i * 5, end: i * 5 + 4, text }));

(async () => {
  await new Promise(r => server.listen(0, r));
  const origin = `http://localhost:${server.address().port}`, url = origin + '/index.html';
  const browser = await chromium.launch();
  const fresh = async (init) => { const ctx = await browser.newContext(); const page = await ctx.newPage(); const errors = []; page.on('pageerror', e => errors.push(e.message)); await page.addInitScript(watchToasts); if (init) await page.addInitScript(init); return { ctx, page, errors }; };

  // 1. settings saved by an older version (language, translate, mode) still load
  {
    const { ctx, page, errors } = await fresh(() => localStorage.setItem('murmur-settings', JSON.stringify({ mode: 'whale', lang: 'hebrew', en: true, spk: true, spkN: '3', restore: true, vocab: 'Morgenthau, Thucydides' })));
    await page.goto(url); await page.waitForTimeout(500);
    await page.click('[data-act=upload]');
    const st = await page.evaluate(() => ({ spk: document.querySelector('#optSpk').checked, n: document.querySelector('#spkN').value, restore: document.querySelector('#optRestore').checked, vocab: document.querySelector('#vocab').value, lang: !!document.querySelector('#lang'), modes: !!document.querySelector('#modes') }));
    check(st.spk && st.n === '3' && st.restore && st.vocab === 'Morgenthau, Thucydides', 'old saved settings still load', JSON.stringify(st));
    check(!st.lang && !st.modes, 'hidden language and mode controls are gone');
    check(errors.length === 0, 'no page errors on load', errors.join('; '));
    const sl = await page.evaluate(() => document.querySelector('#storeState')?.textContent || '(no storage meter)');
    check(/^Browser storage used: \d/.test(sl), 'storage meter shows space used', sl);
    await ctx.close();
  }

  // 2. editing: blocked while a file is unfinished; leaving the page while editing keeps the edits
  {
    const { ctx, page, errors } = await fresh();
    await page.goto(url);
    await page.evaluate(seedFiles, [
      { id: 'done1', name: 'Lecture 3', uploaded: Date.now(), duration: 20, mode: 'distil', status: 'done', folder: '', audio: null, settings: {}, segments: segs(['Realism is about power.', 'States want security.', 'The anarchy of the system.']) },
      { id: 'half1', name: 'Lecture 4', uploaded: Date.now() - 1000, duration: 60, mode: 'distil', status: 'paused', folder: '', audio: null, settings: {}, resumeAt: 10, resumeFrac: 0.2, segments: segs(['First part only.']) },
    ]);
    await page.reload(); await page.waitForTimeout(300);
    await page.click('[data-open=half1]'); await page.click('#editBtn');
    const t1 = await page.evaluate(() => ({ toasts: window.__toasts, editing: document.querySelector('#paper').classList.contains('editing') }));
    check(!t1.editing && t1.toasts.some(t => /finishes transcribing/.test(t)), 'edit is refused while a file is unfinished', t1.toasts.join(' | '));
    await page.click('[data-act=back]');
    await page.click('[data-open=done1]'); await page.click('#editBtn');
    await page.evaluate(() => { document.querySelector('#tvBody .seg[data-i="1"]').textContent = 'States want SECURITY above all.'; });
    await page.click('[data-act=back]'); await page.waitForTimeout(400);
    const saved = await page.evaluate(readFile, 'done1');
    check(saved.segments[1].text === 'States want SECURITY above all.', 'edits are kept when leaving the transcript while editing', saved.segments[1].text);
    check((await page.evaluate(() => window.__toasts)).includes('Edits saved'), 'says the edits were saved');
    await page.click('[data-open=done1]');
    const shown = await page.textContent('#tvBody');
    check(shown.includes('SECURITY above all') && !(await page.evaluate(() => document.querySelector('#paper').classList.contains('editing'))), 'reopened transcript shows the edit, not in edit mode');
    await page.click('#editBtn'); await page.evaluate(() => { document.querySelector('#tvBody .seg[data-i="0"]').textContent = 'Realism is about POWER.'; }); await page.click('#editBtn'); await page.waitForTimeout(300);
    check((await page.evaluate(readFile, 'done1')).segments[0].text === 'Realism is about POWER.', 'Save edits button still saves');
    check(errors.length === 0, 'no page errors while editing', errors.join('; '));
    await ctx.close();
  }

  // 3. a full disk is reported instead of failing silently
  {
    const { ctx, page, errors } = await fresh();
    await page.goto(url);
    const cdp = await ctx.newCDPSession(page);
    await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 50000 });
    await page.click('[data-act=upload]'); await page.setInputFiles('#fileIn', audioFile); await page.click('#goBtn');
    await page.waitForSelector('#dInfo[open]', { timeout: 15000 }).catch(() => {});
    const d = await page.evaluate(() => ({ open: document.querySelector('#dInfo').open, title: document.querySelector('#infoTitle').textContent, body: document.querySelector('#infoBody').textContent }));
    check(d.open && /Storage is full/.test(d.title), 'full storage shows a warning', d.title + ': ' + d.body.slice(0, 90));
    check(errors.length === 0, 'no page errors when storage is full', errors.join('; '));
    await ctx.close();
  }

  // 4. a transcript too long for the account copy says so (account copy faked; it exists only on claude.ai)
  {
    const { ctx, page, errors } = await fresh(() => {
      window.__docs = {};
      const col = { doc: (id) => ({ set: async (b) => { window.__docs[id] = b; }, delete: async () => {} }), onSnapshot: (cb) => setTimeout(() => cb({ docs: [], docChanges: () => [], metadata: { fromCache: false } }), 50) };
      window.claude = { use: async (n) => n === 'db' ? { collection: () => col } : n === 'user' ? { id: () => 'u1' } : null };
    });
    await page.goto(url);
    // random letters barely compress, so this is well over the account copy's limit (~365 KB once packed)
    const words = Array.from({ length: 4000 }, () => Array.from(require('crypto').randomBytes(100), b => 'abcdefghijklmnopqrstuvwxyz'[b % 26]).join(''));
    await page.evaluate(seedFiles, [
      { id: 'small', name: 'Short lecture', uploaded: Date.now(), duration: 20, mode: 'distil', status: 'done', folder: '', audio: null, settings: {}, segments: segs(['A short one.', 'Two lines.']) },
      { id: 'big', name: 'Whole semester (full)', uploaded: Date.now() - 5, duration: 90000, mode: 'distil', status: 'done', folder: '', audio: null, settings: {}, segments: segs(words) },
    ]);
    await page.reload(); await page.waitForTimeout(4000);
    const r = await page.evaluate(() => ({ docs: Object.keys(window.__docs), toasts: window.__toasts }));
    check(r.docs.includes('f-small') && !r.docs.includes('f-big'), 'short transcript goes to the account copy, the huge one does not', r.docs.join(','));
    check(r.toasts.some(t => /too long for the account copy/.test(t)), 'says the long one stays on this device', r.toasts.join(' | '));
    await page.click('[data-open=big]');
    await page.waitForFunction(() => document.querySelector('#tvMeta').textContent.length > 0, null, { timeout: 15000 }).catch(() => {}); const meta = await page.textContent('#tvMeta'); check(meta.includes('kept only on this device'), 'transcript page shows it is only on this device', meta + ' / hash ' + await page.evaluate(() => location.hash));
    check(errors.length === 0, 'no page errors with the account copy', errors.join('; '));
    await ctx.close();
  }

  await browser.close(); server.close();
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
