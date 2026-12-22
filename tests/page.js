// Clicks through the page like a person would. Started by test_page.py: node page.js <url> <folder with recordings> <Murmur folder>
const playwright = require('playwright'), fs = require('fs'), path = require('path');
const [url, sounds, home] = process.argv.slice(2);
let failed = 0;
const check = (ok, name, detail = '') => { if (!ok) failed++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail !== '' ? '  (' + detail + ')' : ''}`); };

(async () => {
  const browser = await playwright[process.env.BROWSER || 'chromium'].launch();
  const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 1280, height: 850 } });
  const page = await ctx.newPage(); page.setDefaultTimeout(8000);
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('dialog', d => { errors.push('dialog: ' + d.message()); d.dismiss(); });
  const text = (sel) => page.textContent(sel);
  const rows = () => page.$$eval('#rows .name', x => x.map(e => e.textContent.trim()));
  const until = (fn, arg) => page.waitForFunction(fn, arg, { polling: 50 });
  const allDone = (n) => until(n => document.querySelectorAll('#rows .dot:not(.err)').length === n, n);
  const add = async (...names) => { await page.click('.mhead [data-act=upload]'); await page.setInputFiles('#fileIn', names.map(n => path.join(sounds, n))); await page.click('#goBtn'); await page.waitForSelector('#dUpload', { state: 'hidden' }); };
  const menu = async (name, action) => { await page.click(`tr:has-text("${name}") [data-menu]`); await page.click(`.menu [data-m=${action}]`); };
  const toast = (part) => until(p => document.querySelector('#toast.on')?.textContent.includes(p), part);
  const shot = async (name) => { if (process.env.SHOTS) await page.screenshot({ path: path.join(process.env.SHOTS, name + '.png') }); };

  await page.goto(url); await page.waitForSelector('#empty:not(.hidden)');
  check((await text('#emptyText')).startsWith('No files yet'), 'first start says what to do');

  // a course folder with its own terms, two recordings, speakers on
  await page.click('[data-act=newFolder]'); await page.fill('#inVal', 'Intro to IR'); await page.press('#inVal', 'Enter');
  await until(() => document.querySelector('#viewTitle').textContent === 'Intro to IR');
  await page.click('.mhead [data-act=upload]'); await page.fill('#vocab', 'Westphalia'); await page.click('#moreBtn'); await page.click('#optSpk'); await page.click('#dUpload [data-close]');
  await page.waitForTimeout(600);
  await add('Week 1 part 1.wav', 'Week 1 part 2.wav');
  await page.waitForSelector('[data-pause]'); await page.click('[data-pause]'); await toast('Paused');
  await page.waitForSelector('[data-resume]'); await until(() => /^Paused/.test(document.querySelector('.mini.paused + span')?.textContent));
  const at = await text('.mini.paused + span'); await page.waitForTimeout(1200);
  check(await text('.mini.paused + span') === at && (await text('#rows')).includes('waits for the paused file'), 'pause stops this file and the ones after it', at);
  await page.click('[data-resume]'); await allDone(2);
  check(true, 'both recordings are transcribed after resume'); await shot('list');
  await page.reload(); await page.click('text=Intro to IR'); await page.click('.mhead [data-act=upload]');
  check(await page.inputValue('#vocab') === 'Westphalia' && await page.isChecked('#optSpk'), 'terms and settings are remembered'); await page.click('#dUpload [data-close]');

  // reading: sections, hints, player
  await page.click('text=Week 1 part 1'); await page.waitForSelector('#tvBody .seg');
  check((await page.$$('#tvBody .seg')).length === 6 && (await page.$$('.sec')).length === 3, 'transcript with a section per speaker turn');
  check((await text('#tvBody')).includes('See you <b>next</b> week & bye.'), 'special characters are shown, not run');
  check(await page.$$eval('.hrow .tag', x => x.map(e => e.textContent).join()) === 'Key point,Exam,Date', 'exam hints', await page.$$eval('.hrow .tag', x => x.map(e => e.textContent).join()));
  await until(() => document.querySelector('#plTime').textContent.endsWith('/ 0:12'));
  await page.click('.ts[data-t="4"]'); await until(() => document.querySelector('.seg.cur')?.textContent.startsWith('The treaty'));
  check(true, 'a click on a time plays from there and marks the line'); await page.evaluate(() => document.querySelector('#audio').pause()); await shot('transcript');

  // speakers
  await page.click('.spk'); await page.fill('#inVal', 'Dr. Cohen'); await page.press('#inVal', 'Enter'); await toast('Also named in 1 other lecture');
  await until(() => document.querySelector('.spk').textContent === 'Dr. Cohen'); check(true, 'a named voice is recognised in the other lecture');

  // editing
  const line = (n) => page.$eval(`.seg[data-i="${n}"]`, e => e.textContent);
  const type = (n, t) => page.$eval(`.seg[data-i="${n}"]`, (e, t) => { e.textContent = t; }, t);
  const caret = (n, start) => page.$eval(`.seg[data-i="${n}"]`, (e, start) => { e.focus(); getSelection().selectAllChildren(e); start ? getSelection().collapseToStart() : getSelection().collapseToEnd(); }, start); // (Home and End only scroll on a Mac)
  await page.click('#editBtn'); await type(0, 'Sovereignty means final authority.'); await page.click('#editBtn'); await toast('Transcript saved');
  await page.click('#editBtn'); await type(1, 'This is on the final.'); await page.waitForTimeout(1500); await page.click('[data-act=back]'); await toast('Transcript saved');
  await page.click('text=Week 1 part 1'); await page.waitForSelector('#tvBody .seg');
  check(await line(0) === 'Sovereignty means final authority.' && await line(1) === 'This is on the final.', 'edits are kept, also when leaving without saving');
  await page.click('#editBtn'); await caret(3, true); await page.keyboard.type('Here is'); await page.keyboard.press('Enter');
  await page.click('#editBtn'); await toast('Transcript saved'); await until(() => !document.querySelector('.editing'));
  check((await line(3)).startsWith('Here is A question'), 'Enter inside a line does not glue words together', await line(3));
  await page.click('#editBtn'); await page.evaluate(() => { const s = document.querySelectorAll('#tvBody .seg'), r = document.createRange(); r.setStartBefore(s[0]); r.setEndAfter(s[1]); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await page.keyboard.press('ControlOrMeta+c'); await caret(4, false); await page.keyboard.press('ControlOrMeta+v');
  await page.click('#editBtn'); await until(() => !document.querySelector('.editing') || document.querySelector('#dCopy[open]'));
  check((await page.$$('#tvBody .seg')).length === 6 && !(await page.isVisible('#dCopy')) && (await line(4)).includes('Yes, exactly.'), 'lines pasted into another line can be saved', await line(4));
  await page.route('**/api/files/*', r => r.request().method() === 'PATCH' ? r.fulfill({ status: 507, json: { error: 'The disk is full.' } }) : r.fallback());
  await page.click('#editBtn'); await type(2, 'Precious words.'); await page.click('#editBtn'); await page.waitForSelector('#dCopy[open]');
  check((await page.inputValue('#copyTa')).includes('Precious words.') && (await text('#copyNote')).includes('disk is full'), 'edits that cannot be saved are shown, not lost');
  await page.click('#dCopy [data-close]'); await page.unroute('**/api/files/*'); await page.click('#editBtn'); await toast('Transcript saved');

  // exports
  const saved = async (click) => { const [d] = await Promise.all([page.waitForEvent('download'), click()]); const p = path.join(sounds, 'dl-' + d.suggestedFilename()); await d.saveAs(p); return [d.suggestedFilename(), fs.readFileSync(p)]; };
  const [pdf, pdfData] = await saved(() => page.click('[data-exp=pdf]'));
  check(pdf === 'Week 1 part 1.pdf' && pdfData.subarray(0, 5).toString() === '%PDF-' && pdfData.length > 3000, 'PDF', pdfData.length);
  const [srt, srtData] = await saved(() => page.click('[data-exp=srt]'));
  check(srt.endsWith('.srt') && srtData.toString().includes('00:00:04,000 --> 00:00:05,800\n[Dr. Cohen] Precious words.'), 'SRT');
  await page.click('[data-act=advExport]'); for (const b of await page.$$('#expFormats input')) await b.check(); await page.click('#expTs');
  const [zip, zipData] = await saved(() => page.click('[data-act=doExport]'));
  const inside = await page.evaluate(async (b64) => { const z = await window.JSZip.loadAsync(b64, { base64: true }), o = {}; for (const [n, f] of Object.entries(z.files)) o[n] = (await f.async('string')).slice(0, 4000); return o; }, zipData.toString('base64'));
  check(zip === 'Week 1 part 1.zip' && Object.keys(inside).length === 6, 'all six formats in one zip', Object.keys(inside).map(n => n.split('.').pop()).join());
  check(inside['Week 1 part 1.txt'] === fs.readFileSync(path.join(home, 'Transcripts', 'Intro to IR', 'Week 1 part 1.txt'), 'utf8'), 'the .txt in the Murmur folder is the same as the exported one');
  const [snd, sndData] = await saved(() => page.click('[data-act=dlAudio]'));
  check(snd === 'Week 1 part 1.wav' && sndData.equals(fs.readFileSync(path.join(sounds, 'Week 1 part 1.wav'))), 'the recording comes back unchanged', snd);

  // the change is saved but the look at the result fails: not "That did not work"
  await page.click('[data-act=back]'); await page.route('**/api/state', r => r.abort());
  await menu('Week 1 part 1', 'rename'); await page.fill('#inVal', 'Week 1 part 1!'); await page.press('#inVal', 'Enter'); await page.waitForSelector('#away:not(.hidden)');
  await page.waitForTimeout(300); const wrong = await page.isVisible('#dInfo'); if (wrong) await page.click('#dInfo [data-close]');
  await page.unroute('**/api/state'); await until(() => document.querySelector('#rows').textContent.includes('part 1!'));
  check(!wrong, 'a saved change is not reported as failed'); await menu('Week 1 part 1!', 'rename'); await page.fill('#inVal', 'Week 1 part 1'); await page.press('#inVal', 'Enter');
  await until(() => !document.querySelector('#rows').textContent.includes('part 1!')); await page.click('text=Week 1 part 1'); await page.waitForSelector('#tvBody .seg');

  // search, merge, a nasty name, delete
  await page.click('[data-act=back]'); await page.click('.mhead [data-act=search]'); await page.fill('#search', 'precious WORDS'); await until(() => document.querySelectorAll('#rows tr').length === 1);
  check((await rows())[0] === 'Week 1 part 1', 'search looks inside transcripts');
  await page.route('**/api/search*', r => r.fulfill({ status: 500, json: { error: 'Broken.' } })); await page.fill('#search', 'part 2'); await page.waitForTimeout(600);
  check((await rows()).length === 0 && (await text('#emptyText')).includes('Search did not work'), 'a failed search says so and does not show older results', (await rows()).join());
  await page.unroute('**/api/search*'); await until(() => document.querySelector('#rows .name')?.textContent.trim() === 'Week 1 part 2').then(() => check(true, 'and works again by itself'), () => check(false, 'and works again by itself'));
  await page.click('.mhead [data-act=search]'); await until(() => document.querySelectorAll('#rows tr').length === 2);
  await page.click('#selAll'); await page.click('#mergeBtn'); check(await page.inputValue('#mergeName') === 'Week 1 (full)', 'merge suggests a name', await page.inputValue('#mergeName'));
  await page.click('[data-act=doMerge]'); await until(() => document.querySelector('#tvTitle').textContent === 'Week 1 (full)' && document.querySelectorAll('#tvBody .seg').length === 12);
  check(await page.$eval('.seg[data-i="6"]', e => e.dataset.s) === '12' && !(await page.isVisible('#player')), 'merged times go on from one part to the next');
  await page.click('[data-act=back]'); await page.click('.navitem[data-folder=""]'); await add('<img src=x onerror=alert(1)>.wav'); await allDone(4);
  check((await rows())[0] === '<img src=x onerror=alert(1)>', 'a file name is shown as text', (await rows())[0]);
  await menu('<img', 'move'); await page.click('#moveList button:nth-child(2)'); await toast('Moved');
  await menu('<img', 'again'); await page.click('#cfOk'); await page.waitForSelector('[data-pause]'); await allDone(4); check(true, 'transcribe again');
  await menu('<img', 'delete'); await shot('delete'); await page.click('#cfOk'); await until(() => document.querySelectorAll('#rows tr').length === 3);
  check(!fs.readdirSync(path.join(home, 'Transcripts', 'Intro to IR')).some(n => n.includes('img')), 'delete also removes the text copy');

  // a failed file can have text with your corrections: Retry asks first
  await add('broken.wav'); await page.waitForSelector('.dot.err'); await menu('broken', 'again'); await page.waitForTimeout(200);
  const asked = await page.isVisible('#dConfirm') && (await text('#cfText')).includes('will be lost'); check(asked, 'retry asks before it replaces your corrections');
  if (asked) await page.click('#dConfirm [data-close]'); await menu('broken', 'delete'); await page.click('#cfOk'); await until(() => document.querySelectorAll('#rows tr').length === 3);

  // closing
  await page.click('[data-act=quit]'); await page.click('#cfOk'); await page.waitForSelector('#away:not(.hidden)');
  check((await text('#away')).startsWith('Murmur is closed'), 'quit says so'); await shot('closed');
  check(errors.length === 0, 'no errors on the page', errors.join(' | '));
  await browser.close(); process.exit(failed ? 1 : 0);
})().catch(e => { console.log('FAIL  ' + e.message.split('\n').slice(0, 6).join('\n      ')); process.exit(1); });
