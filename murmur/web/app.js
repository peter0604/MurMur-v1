// The page. Everything is kept and transcribed by the Murmur program on this Mac (murmur/server.py); the page asks it
// how things stand, shows them, and sends your clicks.
import { EXP, esc, fmt, fmtDur, groups, rtlText, safeName, spk } from './formats.js';
import { findHints } from './hints.js';

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const fmtDate = (t) => new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
const size = (b) => b >= 1e9 ? (b / 1e9).toFixed(1) + ' GB' : (b / 1e6).toFixed(1) + ' MB';
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
function toast(t) { const el = $('#toast'); el.textContent = t; el.classList.add('on'); clearTimeout(toast.t); toast.t = setTimeout(() => el.classList.remove('on'), 2600); }

// ---------- talking to Murmur ----------
class Away extends Error {}
async function api(path, method = 'GET', body) {
  let r;
  try { r = await fetch('/api/' + path, { method, headers: { 'X-Murmur': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body) }); }
  catch { away(true); throw new Away('Murmur is not running. Open the Murmur app again.'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Something went wrong (' + r.status + ')');
  return data;
}
// do something, look at the result at once, and say so when it did not work
async function act(path, method, body) {
  let result = null;
  try { result = await api(path, method, body); } catch (e) { info('That did not work', `<p>${esc(e.message)}</p>`); }
  await refresh().catch(() => {}); // the list catches up later if this fails; what was done stays done
  return result;
}
const mem = { files: new Map(), folders: new Map() };
const files = () => [...mem.files.values()]; // newest first
const folders = () => [...mem.folders.values()];
const RUNNING = ['stage', 'frac', 'textRev', 'resumeFrac'];
const settled = (f) => JSON.stringify(f, (k, v) => RUNNING.includes(k) ? undefined : v); // everything but the progress
let quitting = false, first = true;
function away(on) { $('#away').classList.toggle('hidden', !on); }
let refreshing = null, again = false;
function refresh() { // one at a time; a request during another one asks once more afterwards
  if (refreshing) { again = true; return refreshing; }
  refreshing = (async () => { do { again = false; await load(); } while (again); })().finally(() => { refreshing = null; });
  return refreshing;
}
async function load() {
  const s = await api('state'); away(false);
  const old = mem.files, before = [...old.values()].map(settled).join() + JSON.stringify(folders());
  mem.files = new Map(s.files.map(f => [f.id, f])); mem.folders = new Map(s.folders.map(x => [x.id, x]));
  const changed = first || before !== files().map(settled).join() + JSON.stringify(folders());
  if (searchTrouble) search();
  if (first) { first = false; route(); }
  else if (changed) render(); else for (const f of files()) if (f.status === 'working') tick(f);
  const f = view.id && mem.files.get(view.id), was = view.id && old.get(view.id);
  if (view.id && !f) return go('');
  if (f && was && !editing) {
    if (f.textRev !== openText.rev) await loadText(f.id); else if (settled(f) !== settled(was)) renderTranscript();
    else if (f.stage !== was.stage) $('#tvStage') && ($('#tvStage').textContent = stageLine(f));
  }
}
async function poll() {
  if (quitting) return;
  await refresh().catch(() => {});
  const busy = files().some(f => f.status === 'working' || (f.status === 'paused' && !f.held));
  setTimeout(poll, document.hidden ? 5000 : busy ? 1000 : 3000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !quitting) refresh().catch(() => {}); });
async function withText(id) { const f = await api('files/' + id); return f; }

// ---------- saving files to the Downloads folder ----------
function saveFile(name, data) {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type: 'text/plain;charset=utf-8' }));
  download(url, name); setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function download(url, name) { const a = document.createElement('a'); a.href = url; a.download = name; document.body.append(a); a.click(); a.remove(); }
function showText(title, note, text) { $('#copyTitle').firstChild.textContent = title; $('#copyNote').textContent = note; $('#copyTa').value = text; $('#dCopy').showModal(); }
async function copy(text) { try { await navigator.clipboard.writeText(text); toast('Copied to clipboard'); } catch { showText('Copy this text', 'The browser did not allow copying by itself. Press Copy here.', text); } }

// ---------- list view ----------
const view = { folder: '', id: null }; let selected = new Set(), found = null, searchTrouble = '';
const CHECK = '<svg viewBox="0 0 24 24"><path d="m5 12 5 5 9-10"/></svg>';
const PAUSE_ICON = '<svg viewBox="0 0 24 24"><path d="M9 6v12M15 6v12"/></svg>', PLAY_ICON = '<svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z"/></svg>';
const pct = (x) => Math.round((x || 0) * 100);
function statusHTML(f) {
  if (f.status === 'done') return `<span class="dot" title="Done">${CHECK}</span>`;
  if (f.status === 'error') return `<span class="dot err" title="${esc(f.stage)}">!</span><span class="errtxt" title="${esc(f.stage)}"><b>Failed</b><small>${esc(f.stage || 'Unknown error')}</small></span>`;
  if (f.status === 'paused') return `<span class="mini paused"><b style="width:${pct(f.resumeFrac)}%"></b></span><span>${f.held === false ? 'Pausing… finishing this step' : 'Paused' + (pct(f.resumeFrac) ? ' at ' + pct(f.resumeFrac) + '%' : '')}</span><button class="pz go" data-resume="${f.id}" title="Resume" aria-label="Resume">${PLAY_ICON}</button>`;
  if (f.status === 'queued') return files().some(x => x.status === 'paused') ? 'Queued · waits for the paused file' : 'Queued';
  return `<span class="mini"><b style="width:${pct(f.frac)}%"></b></span><span>${esc(f.stage || 'Working')}</span><button class="pz" data-pause="${f.id}" title="Pause" aria-label="Pause">${PAUSE_ICON}</button>`;
}
const shown = () => files().filter(f => (!view.folder || f.folder === view.folder) && (!found || found.has(f.id)));
function render() {
  if (view.folder && !mem.folders.has(view.folder)) view.folder = '';
  const list = shown(), fo = mem.folders.get(view.folder);
  $('#viewTitle').textContent = fo ? fo.name : 'Recent files';
  $('#rows').innerHTML = list.map(f => `<tr class="row"><td><input type="checkbox" class="chk" data-sel="${f.id}" ${selected.has(f.id) ? 'checked' : ''} aria-label="Select"></td>
    <td class="name"><button data-open="${f.id}">${esc(f.name)}</button></td><td class="hide-sm">${esc(fmtDate(f.uploaded))}</td><td class="hide-sm">${f.duration ? fmtDur(f.duration) : ''}</td>
    <td><div class="st" data-st="${f.id}">${statusHTML(f)}</div></td>
    <td><button class="icon" data-menu="${f.id}" aria-label="File actions">⋯</button></td></tr>`).join('');
  $('#empty').classList.toggle('hidden', list.length > 0);
  $('#emptyText').innerHTML = searchTrouble ? esc(searchTrouble) : found ? 'Nothing found.' : 'No files yet. Press <b>Transcribe files</b> to add an audio or video file, or drop one here.';
  $('#folderList').innerHTML = folders().map(x => `<button class="navitem ${view.folder === x.id ? 'on' : ''}" data-folder="${x.id}">▸ ${esc(x.name)}</button>`).join('');
  $$('.navitem[data-folder=""]').forEach(b => b.classList.toggle('on', !view.folder));
  selected = new Set([...selected].filter(id => mem.files.has(id)));
  $('#bulk').classList.toggle('on', selected.size > 0); $('#bulkN').textContent = selected.size + ' selected'; $('#mergeBtn').classList.toggle('hidden', selected.size < 2);
  $('#selAll').checked = list.length > 0 && list.every(f => selected.has(f.id));
}
function tick(f) { const cell = $(`[data-st="${f.id}"]`); if (cell) cell.innerHTML = statusHTML(f); } // one row, without redrawing the table
let searchTimer = 0;
$('#search').oninput = () => { clearTimeout(searchTimer); searchTimer = setTimeout(search, 200); };
async function search() {
  const q = $('#search').value.trim(); let ids = null, trouble = '';
  try { if (q) ids = (await api('search?q=' + encodeURIComponent(q))).ids; }
  catch (e) { ids = []; trouble = 'Search did not work. ' + e.message; } // load() tries again
  if (q !== $('#search').value.trim()) return; // you typed on meanwhile
  found = ids && new Set(ids); searchTrouble = trouble; render();
}

// ---------- transcript view ----------
let openText = { id: null, rev: -1, segments: [] }; // the lines of the open file
let curHints = [], hintFilter = '', editing = false;
const current = () => { const f = mem.files.get(view.id); return f && { ...f, segments: openText.id === f.id ? openText.segments : [] }; };
async function loadText(id) {
  const f = await withText(id); if (view.id !== id || editing) return;
  openText = { id, rev: f.textRev, segments: f.segments }; renderTranscript();
}
const stageLine = (f) => (f.status === 'paused' ? 'Paused. Press play in the list to go on' : f.stage || 'Waiting in queue') + '. Text appears here as it is transcribed.';
function renderTranscript() {
  if (editing) return; // redrawing would throw away unsaved edits
  const f = current(); if (!f) return go('');
  $('#tvTitle').textContent = $('#plTitle').textContent = f.name;
  $('#tvMeta').textContent = fmtDate(f.uploaded) + (f.duration ? ' · ' + fmtDur(f.duration) : '') + (f.mergedFrom ? ' · merged from ' + f.mergedFrom.length + ' parts' : '');
  curHints = findHints(f.segments); const hintSet = new Set(curHints.map(h => h.i)); renderHints(f);
  const auto = (k) => f.autoNames && f.autoNames[k];
  $('#tvBody').innerHTML = (f.status !== 'done' && f.status !== 'error' ? `<p class="note" id="tvStage">${esc(stageLine(f))}</p>` : '') +
    (f.status === 'error' ? `<p class="warn">${esc(f.stage)}</p>` : '') + (f.note ? `<p class="warn">${esc(f.note)}</p>` : '') +
    groups(f).map(sec => `<div class="sec">${sec.speaker ? `<h3><button class="spk${auto(sec.speaker) ? ' auto' : ''}" data-spk="${sec.speaker}" title="${auto(sec.speaker) ? 'Recognised by voice. Click to rename' : 'Rename this speaker'}">${esc(spk(f, sec.speaker))}</button></h3>` : ''}<p>${sec.segs.map(s => `<span class="ts" data-t="${s.start}">(${fmt(s.start)})</span> <span class="seg${hintSet.has(s.i) ? ' hint' : ''}" data-i="${s.i}" data-s="${s.start}" data-e="${s.end}">${esc(s.text)}</span>`).join(' ')}</p></div>`).join('');
  $('#tvBody').dir = rtlText(f.segments.map(s => s.text).join(' ').slice(0, 2000)) ? 'rtl' : 'ltr';
  $('#audioSize').textContent = f.hasAudio ? size(f.audioSize) : 'The recordings stay with the original parts';
  $('[data-act=dlAudio]').disabled = !f.hasAudio;
}
const HINT_CLASS = { 'Exam': 'exam', 'Key point': 'key', 'List': 'list', 'Definition': 'def', 'Date': 'date', 'Question': 'q' };
function renderHints(f) {
  const box = $('#hints');
  box.classList.toggle('hidden', !f || !f.segments.length); if (!f || !f.segments.length) return;
  if (!curHints.length) { box.innerHTML = `<div class="hh"><b>Exam hints</b></div><p class="note">${f.status === 'done' ? 'No flagged moments found in this lecture.' : 'Looking for flagged moments as the text comes in…'}</p>`; return; }
  const counts = {}; curHints.forEach(h => counts[h.tag] = (counts[h.tag] || 0) + 1);
  if (hintFilter && !counts[hintFilter]) hintFilter = '';
  const rows = curHints.filter(h => !hintFilter || h.tag === hintFilter);
  box.innerHTML = `<div class="hh"><b>Exam hints</b><span class="note">${count(curHints.length, 'moment')} worth reviewing</span><button class="btn ghost" data-act="copyHints">Copy</button></div>
    <div class="hchips"><button class="chip ${hintFilter ? '' : 'on'}" data-hf="">All ${curHints.length}</button>${Object.keys(HINT_CLASS).filter(t => counts[t]).map(t => `<button class="chip ${hintFilter === t ? 'on' : ''}" data-hf="${t}">${t} ${counts[t]}</button>`).join('')}</div>
    <div class="hlist">${rows.map(h => `<button class="hrow" data-hint="${h.i}" data-t="${h.t}"><span class="htime">${fmt(h.t)}</span><span class="tag tag-${HINT_CLASS[h.tag]}">${h.tag}</span><span class="htext">${esc(h.text)}</span></button>`).join('')}</div>`;
}
function openFile(id) {
  const f = mem.files.get(id);
  view.id = id; hintFilter = ''; openText = { id: null, rev: -1, segments: [] };
  $('#listView').classList.add('hidden'); $('#fileView').classList.remove('hidden');
  renderTranscript(); loadText(id).catch(e => toast(e.message));
  $('#player').classList.toggle('hidden', !f.hasAudio);
  if (f.hasAudio) { A.src = `/api/files/${id}/audio`; A.playbackRate = +$('#plSpeed').value; } else A.removeAttribute('src');
  scrollTo(0, 0);
}
function go(hash) { if (location.hash.slice(1) !== hash) location.hash = hash; else route(); }
function route() {
  leaveEditing();
  const id = location.hash.slice(3);
  if (location.hash.startsWith('#f-') && mem.files.has(id)) return openFile(id);
  view.id = null; A.pause(); A.removeAttribute('src');
  $('#fileView').classList.add('hidden'); $('#player').classList.add('hidden'); $('#listView').classList.remove('hidden'); render();
}
addEventListener('hashchange', route);

// player
const A = $('#audio');
const PLAY = '<path d="M7 4v16l13-8z" fill="currentColor"/>', PAUSE = '<path d="M7 4h3v16H7zM14 4h3v16h-3z" fill="currentColor"/>';
const play = () => A.play().catch(e => { if (e.name === 'NotSupportedError') toast('This browser cannot play this kind of file. The transcript is not affected.'); });
const playFrom = (t) => { if (!A.getAttribute('src')) return; A.currentTime = t; play(); };
$('#plPlay').onclick = () => { A.paused ? play() : A.pause(); };
A.onplay = () => { $('#plIcon').innerHTML = PAUSE; }; A.onpause = () => { $('#plIcon').innerHTML = PLAY; };
$('#plSeek').oninput = (e) => { if (A.duration) A.currentTime = e.target.value / 1000 * A.duration; };
$('#plVol').oninput = (e) => { A.volume = +e.target.value; };
$('#plSpeed').onchange = (e) => { A.playbackRate = +e.target.value; };
let lastCur = null;
A.onloadedmetadata = A.ontimeupdate = () => {
  const t = A.currentTime, d = isFinite(A.duration) ? A.duration : 0;
  $('#plTime').textContent = fmt(t) + ' / ' + fmt(d); $('#plSeek').value = d ? t / d * 1000 : 0;
  const cur = A.paused && !t ? null : $$('#tvBody .seg').find(s => t >= +s.dataset.s && t < +s.dataset.e);
  if (cur !== lastCur) { lastCur?.classList.remove('cur'); cur?.classList.add('cur'); lastCur = cur; }
};
addEventListener('keydown', (e) => { if (view.id && e.code === 'Space' && !editing && !e.target.closest('input,select,textarea,button,dialog')) { e.preventDefault(); $('#plPlay').click(); } });

// edit transcript
function setEditing(on) {
  editing = on; $('#paper').classList.toggle('editing', on); $('#editBtn').textContent = on ? 'Save edits' : 'Edit transcript';
  $$('#tvBody .seg').forEach(s => { try { s.contentEditable = on ? 'plaintext-only' : 'false'; } catch { s.contentEditable = 'true'; } }); // (older Firefox)
}
const typed = () => $$('#tvBody .seg').map(s => s.innerText.replace(/\s+/g, ' ').trim()); // innerText: a line break is a space, not nothing
async function saveEdits(id, texts, before) { // on trouble your text is shown, never lost
  if (texts.every((t, i) => t === before[i])) return true;
  try { await api('files/' + id, 'PATCH', { texts, before }); toast('Transcript saved'); return true; }
  catch (e) { showText('Your edits were not saved', e.message + ' Here is your text, so nothing is lost.', texts.filter(Boolean).join('\n')); return false; }
}
async function toggleEdit() {
  const f = current(); if (!f) return;
  if (!editing) {
    if (f.status !== 'done' && f.status !== 'error') return toast('Wait until it finishes transcribing, then edit');
    if (!f.segments.length) return toast('There is no text to edit');
    return setEditing(true);
  }
  if (await saveEdits(f.id, typed(), f.segments.map(s => s.text))) { setEditing(false); await loadText(f.id); }
}
function leaveEditing() { // going back or to another file while editing keeps the edits
  if (!editing) return;
  const texts = typed(); setEditing(false); saveEdits(openText.id, texts, openText.segments.map(s => s.text));
}

// ---------- exports ----------
async function exportFiles(ids, fmts, ts) {
  if (!fmts.length) return toast('Pick at least one format');
  try {
    const list = (await Promise.all(ids.map(withText))).filter(f => f.segments.length);
    if (!list.length) return toast('Nothing transcribed to export yet');
    if (list.length === 1 && fmts.length === 1) return saveFile(safeName(list[0].name) + '.' + fmts[0], await EXP[fmts[0]](list[0], ts));
    const z = new window.JSZip(), used = new Set();
    for (const f of list) {
      let name = safeName(f.name); for (let n = 2; used.has(name.toLowerCase()); n++) name = `${safeName(f.name)} (${n})`;
      used.add(name.toLowerCase());
      for (const x of fmts) z.file(name + '.' + x, await EXP[x](f, ts));
    }
    saveFile(list.length === 1 ? safeName(list[0].name) + '.zip' : 'transcripts.zip', await z.generateAsync({ type: 'blob' }));
  } catch (e) { info('Could not export', `<p>${esc(e.message)}</p>`); }
}
let exportIds = [];
function openExport(ids) {
  exportIds = ids; $('#expTitle').firstChild.textContent = 'Export ' + count(ids.length, 'transcript');
  $('#expFormats').innerHTML = ['pdf', 'docx', 'txt', 'csv', 'srt', 'vtt'].map(x => `<label class="opt"><input type="checkbox" class="chk" value="${x}"> Export as ${x.toUpperCase()}</label>`).join('');
  $('#dExport').showModal();
}

// ---------- dialogs ----------
function ask(title, value, cb) { $('#inTitle').firstChild.textContent = title; $('#inVal').value = value || ''; $('#inForm').onsubmit = (e) => { e.preventDefault(); const v = $('#inVal').value.trim(); if (v) { $('#dInput').close(); cb(v); } }; $('#dInput').showModal(); $('#inVal').select(); }
function confirmThis(title, text, button, cb) { $('#cfTitle').textContent = title; $('#cfText').textContent = text; $('#cfOk').textContent = button; $('#cfOk').onclick = () => { $('#dConfirm').close(); cb(); }; $('#dConfirm').showModal(); }
function info(title, html) { $('#infoTitle').firstChild.textContent = title; $('#infoBody').innerHTML = html; if (!$('#dInfo').open) $('#dInfo').showModal(); }
async function each(ids, fn) { for (const id of ids) if (!await fn(id)) return false; return true; }
function moveTo(ids) {
  $('#moveList').innerHTML = ['<button class="navitem" data-mv="">Recent files (no folder)</button>', ...folders().map(x => `<button class="navitem" data-mv="${x.id}">▸ ${esc(x.name)}</button>`)].join('');
  $('#moveList').onclick = async (e) => { const b = e.target.closest('[data-mv]'); if (!b) return; $('#dMove').close(); if (await each(ids, id => act('files/' + id, 'PATCH', { folder: b.dataset.mv }))) toast('Moved'); };
  $('#dMove').showModal();
}
function deleteFiles(ids) {
  confirmThis('Are you sure?', `Delete ${ids.length > 1 ? ids.length + ' files' : '“' + mem.files.get(ids[0]).name + '”'}, with the recording? This can't be undone.`, 'Delete', async () => { ids.forEach(id => selected.delete(id)); await each(ids, id => act('files/' + id, 'DELETE')); });
}
function quit() {
  const busy = files().some(f => f.status === 'working' || f.status === 'queued');
  confirmThis('Quit Murmur?', busy ? 'A transcription is running. It goes on from the same place when you open Murmur again.' : 'Open it again with the Murmur icon.', 'Quit', async () => {
    quitting = true; await api('quit', 'POST').catch(() => {});
    away(true); $('#away').textContent = 'Murmur is closed. You can close this page.';
  });
}

// row menu
function rowMenu(id, anchor) {
  closeMenu(); const f = mem.files.get(id); if (!f) return;
  const running = f.status === 'working' || f.status === 'queued', b = (m, text, small) => `<button data-m="${m}">${text}${small ? `<small>${small}</small>` : ''}</button>`;
  const m = document.createElement('div'); m.className = 'menu';
  m.innerHTML = b('open', 'Open transcript') + b('export', 'Export transcript') + b('share', 'Copy text') + (f.hasAudio ? b('audio', 'Download audio', size(f.audioSize)) : '') + (running ? b('pause', 'Pause transcribing') : '') + (f.status === 'paused' ? b('resume', 'Resume transcribing') : '') +
    b('move', 'Move to folder') + (f.hasAudio && (f.status === 'done' || f.status === 'error') ? b('again', f.status === 'error' ? 'Retry transcription' : 'Transcribe again') : '') + b('rename', 'Rename file') + b('delete', 'Delete file');
  document.body.append(m);
  const r = anchor.getBoundingClientRect(); m.style.top = Math.max(8, Math.min(r.bottom + 4, innerHeight - m.offsetHeight - 8)) + 'px'; m.style.left = Math.max(8, r.right - m.offsetWidth) + 'px';
  m.onclick = (e) => { const a = e.target.closest('[data-m]')?.dataset.m; if (!a) return; closeMenu(); fileAction(a, id); };
}
function closeMenu() { $$('.menu').forEach(m => m.remove()); }
addEventListener('click', (e) => { if (!e.target.closest('.menu,[data-menu]')) closeMenu(); });
async function fileAction(a, id) {
  const f = mem.files.get(id); if (!f) return;
  if (a === 'open') go('f-' + id);
  if (a === 'export') openExport([id]);
  if (a === 'share') { const g = await withText(id).catch(e => toast(e.message)); if (g) g.segments.length ? copy(EXP.txt(g, false)) : toast('Nothing transcribed yet'); }
  if (a === 'audio' && f.hasAudio) download(`/api/files/${id}/audio?download=1`, f.fileName || f.name);
  if (a === 'move') moveTo([id]);
  if (a === 'pause' && await act(`files/${id}/pause`, 'POST')) toast('Paused. Nothing else transcribes until you resume');
  if (a === 'resume') act(`files/${id}/resume`, 'POST');
  if (a === 'again') { const run = () => act(`files/${id}/again`, 'POST'); f.status === 'error' ? run() : confirmThis('Transcribe again?', 'The new text replaces this one, with your edits and speaker names.', 'Transcribe again', run); }
  if (a === 'rename') ask('Rename file', f.name, name => act('files/' + id, 'PATCH', { name }));
  if (a === 'delete') deleteFiles([id]);
}

// ---------- speakers ----------
function renameSpeaker(k) {
  const f = mem.files.get(view.id); if (!f) return;
  ask('Rename speaker', spk(f, k), async v => {
    const reset = v.toLowerCase() === ('speaker ' + k), r = await act(`files/${f.id}/speakers/${k}`, 'POST', { name: reset ? '' : v }); if (!r) return;
    toast(reset ? 'Name removed' : !r.inFolder ? 'Renamed in this transcript' : !r.learned ? 'Renamed' : r.others ? `Renamed. Also named in ${count(r.others, 'other lecture')} in this folder` : 'Renamed. Murmur will recognise this voice in this folder');
  });
}

// ---------- merge parts into one transcript ----------
let mergeIds = [];
function openMerge(ids) {
  const list = ids.map(id => mem.files.get(id)).filter(Boolean);
  if (list.length < 2) return toast('Select at least two files to merge');
  if (list.some(f => f.status !== 'done')) return toast('Only finished transcripts can be merged');
  mergeIds = list.sort((a, b) => a.uploaded - b.uploaded).map(f => f.id);
  let pre = list[0].name; for (const f of list) while (!f.name.startsWith(pre)) pre = pre.slice(0, -1);
  $('#mergeName').value = (pre.replace(/[\s(\-–,_]+$/, '').replace(/[\s(\-–,_]*\b(part|pt|p)$/i, '').trim() || list[0].name) + ' (full)';
  drawMerge(); $('#dMerge').showModal();
}
function drawMerge() {
  const arrow = (dir, k, off) => `<button class="icon" data-mv-${dir}="${k}" aria-label="Move ${dir}" ${off ? 'disabled' : ''}><svg viewBox="0 0 24 24"><path d="${dir === 'up' ? 'm6 15 6-6 6 6' : 'm6 9 6 6 6-6'}"/></svg></button>`;
  $('#mergeList').innerHTML = mergeIds.map((id, k) => { const f = mem.files.get(id); return `<div class="mrow"><span class="mnum">${k + 1}</span><span class="mname">${esc(f.name)}<small>${fmtDur(f.duration)}</small></span>${arrow('up', k, k === 0)}${arrow('down', k, k === mergeIds.length - 1)}</div>`; }).join('');
}
async function doMerge() {
  $('#dMerge').close();
  const f = await act('merge', 'POST', { ids: mergeIds, name: $('#mergeName').value.trim() }); if (!f) return;
  selected.clear(); toast('Merged. The original parts are kept.'); go('f-' + f.id);
}

// ---------- add recordings ----------
let picked = [], sending = false;
const OKEXT = /\.(mp3|m4a|wav|ogg|oga|flac|aac|opus|wma|amr|mp4|m4b|webm|ogv|mov|mkv|m4v|3gp|mpeg|mpga|mpg|caf|aif|aiff|qta)$/i;
function pick(list) {
  const ok = [...list].filter(f => /^(audio|video)\//.test(f.type) || OKEXT.test(f.name));
  if (!ok.length) return toast('That is not an audio or video file');
  picked = ok; const total = size(ok.reduce((a, f) => a + f.size, 0));
  $('#pickedName').textContent = ok.length === 1 ? ok[0].name + ' · ' + total : ok.length + ' files · ' + total;
}
const drop = $('#drop');
drop.ondragover = (e) => { e.preventDefault(); drop.classList.add('over'); };
drop.ondragleave = () => drop.classList.remove('over');
drop.ondrop = (e) => { e.preventDefault(); drop.classList.remove('over'); pick(e.dataTransfer.files); };
$('#fileIn').onchange = (e) => pick(e.target.files);
addEventListener('dragover', (e) => { if (e.dataTransfer?.types?.includes('Files')) e.preventDefault(); }); // a file dropped beside the box must not replace the page
addEventListener('drop', (e) => { if (e.target.closest('#drop') || !e.dataTransfer?.files?.length) return; e.preventDefault(); if (view.id || sending) return; if (!$('#dUpload').open) openUpload(); pick(e.dataTransfer.files); });

// settings are remembered; course terms belong to the open folder (one list per course), outside folders there is one shared list
let sharedTerms = '', termsTimer = 0;
function saveSettings() { try { localStorage.setItem('murmur-settings', JSON.stringify({ spk: $('#optSpk').checked, spkN: $('#spkN').value, restore: $('#optRestore').checked, vocab: sharedTerms })); } catch {} }
try {
  const st = JSON.parse(localStorage.getItem('murmur-settings') || 'null');
  if (st) { $('#optSpk').checked = !!st.spk; if (st.spkN) $('#spkN').value = st.spkN; $('#optRestore').checked = !!st.restore; sharedTerms = st.vocab || ''; }
} catch {}
$('#spkBox').classList.toggle('hidden', !$('#optSpk').checked);
$('#optSpk').onchange = (e) => { $('#spkBox').classList.toggle('hidden', !e.target.checked); saveSettings(); };
$('#spkN').onchange = $('#optRestore').onchange = saveSettings;
$('#vocab').oninput = () => {
  const fo = mem.folders.get(view.folder), vocab = $('#vocab').value;
  if (!fo) { sharedTerms = vocab; return saveSettings(); }
  fo.vocab = vocab; clearTimeout(termsTimer); termsTimer = setTimeout(() => api('folders/' + fo.id, 'PATCH', { vocab }).catch(e => toast('Course terms not saved: ' + e.message)), 400);
};
function openUpload() {
  const fo = mem.folders.get(view.folder);
  picked = []; $('#pickedName').textContent = ''; $('#fileIn').value = '';
  $('#vocab').value = fo ? fo.vocab : sharedTerms; $('#vocabLab').textContent = fo ? `Course terms for “${fo.name}”` : 'Course terms and names (optional)';
  $('#dUpload').showModal();
}
function send(file, query, onProgress) {
  return new Promise((ok, fail) => {
    const x = new XMLHttpRequest(); x.open('POST', '/api/files?' + new URLSearchParams(query)); x.setRequestHeader('X-Murmur', '1'); x.responseType = 'json';
    x.upload.onprogress = (e) => onProgress(e.loaded);
    x.onload = () => x.status === 201 ? ok(x.response) : fail(new Error(x.response?.error || 'Something went wrong (' + x.status + ')'));
    x.onerror = () => fail(new Error('The file could not be read, or Murmur is not running.'));
    x.send(file);
  });
}
async function startTranscribe() {
  if (!picked.length) return toast('Choose a file first');
  if (sending) return;
  const settings = JSON.stringify({ restore: $('#optRestore').checked, vocab: $('#vocab').value.trim(), speakers: $('#optSpk').checked ? $('#spkN').value : null });
  const folder = view.folder, btn = $('#goBtn'), total = picked.reduce((a, f) => a + f.size, 0) || 1, failed = []; let done = 0;
  sending = true; btn.disabled = true;
  for (const file of picked) {
    try { await send(file, { name: file.name, folder, settings }, n => { btn.textContent = `Adding… ${Math.min(100, Math.round((done + n) / total * 100))}%`; }); } catch (e) { failed.push([file.name, e.message]); }
    done += file.size;
  }
  sending = false; btn.disabled = false; btn.textContent = 'Transcribe'; $('#dUpload').close();
  refresh().catch(() => {});
  if (failed.length) info('Not added', failed.map(([n, m]) => `<p><b>${esc(n)}</b><br>${esc(m)}</p>`).join(''));
}
addEventListener('beforeunload', (e) => { if (sending || editing) { e.preventDefault(); e.returnValue = ''; } });

// ---------- clicks ----------
const HELP = `<p><b>Where does it happen?</b> On this Mac, without internet. Recordings are never uploaded.</p>
<p><b>Your files.</b> Everything is in the <b>Murmur</b> folder in your home folder. <b>Transcripts</b> holds a plain text copy of every transcript, sorted by course. Edit here in Murmur, not in those copies: Murmur writes them again after each change. <b>Data</b> holds the recordings; leave it to Murmur.</p>
<p><b>Closing the page.</b> Transcribing goes on. Open the page again with the Murmur icon. After a restart it goes on where it stopped.</p>
<p><b>Speakers.</b> Detect automatically works well for a lecture with questions; picking the exact number is more reliable. Click a speaker label to rename it. Inside a folder, Murmur remembers that voice and names it in the folder's other lectures. A different room or microphone can stop it matching: rename once more and it learns.</p>
<p><b>Course terms.</b> Each folder keeps its own list. A word that sounds like a term gets the term's spelling. For Hebrew write <b>Knesset = כנסת</b> (or just the Hebrew): the Hebrew is added after the first mention.</p>
<p><b>Merge.</b> Select two or more finished transcripts and press Merge to join the parts of one lecture.</p>
<p><b>Check names and numbers.</b> No transcript is perfect. Click a time to hear that moment.</p>
<p class="note">Speech model: NVIDIA Parakeet TDT 0.6B v2 (CC BY 4.0). Speech detection: pyannote segmentation 3.0 (MIT). Voices: WeSpeaker ResNet34-LM (CC BY 4.0).</p>`;
const ACTIONS = {
  upload: openUpload, browse: () => $('#fileIn').click(), startTranscribe, quit, doMerge, edit: toggleEdit,
  reveal: async () => { const r = await act('reveal', 'POST'); if (r) toast('Your files are in ' + r.folder); },
  moreSettings: () => { const h = $('#moreBox').classList.toggle('hidden'); $('#moreBtn').textContent = 'Speaker recognition & more settings ' + (h ? '▾' : '▴'); },
  search: () => { const s = $('#search'); s.classList.toggle('on'); if (s.classList.contains('on')) s.focus(); else { s.value = ''; search(); } },
  newFolder: () => ask('New folder', '', async name => { const x = await act('folders', 'POST', { name }); if (x) { view.folder = x.id; render(); } }),
  faq: () => info('How it works', HELP),
  bulkExport: () => openExport([...selected]), bulkMove: () => moveTo([...selected]), bulkDelete: () => deleteFiles([...selected]), bulkMerge: () => openMerge([...selected]),
  doExport: () => { exportFiles(exportIds, $$('#expFormats input:checked').map(i => i.value), $('#expTs').checked); $('#dExport').close(); },
  back: () => go(''), advExport: () => openExport([view.id]),
  toggleTs: () => { const c = $('#showTs'); c.checked = !c.checked; $('#tvBody').classList.toggle('hide-ts', !c.checked); },
  share: () => fileAction('share', view.id), dlAudio: () => fileAction('audio', view.id), rename: () => fileAction('rename', view.id), delete: () => fileAction('delete', view.id),
  copyHints: () => copy('Exam hints: ' + mem.files.get(view.id).name + '\n' + curHints.map(h => `[${fmt(h.t)}] ${h.tag}: ${h.text}`).join('\n')),
  copyTa: () => { $('#copyTa').select(); if (!document.execCommand('copy')) return; toast('Copied to clipboard'); },
};
document.addEventListener('click', (e) => {
  const at = (sel) => e.target.closest(sel); let b;
  if (at('[data-close]')) return at('dialog').close();
  if ((b = at('[data-open]'))) return go('f-' + b.dataset.open);
  if ((b = at('[data-menu]'))) return rowMenu(b.dataset.menu, b);
  if ((b = at('[data-folder]'))) { view.folder = b.dataset.folder; selected.clear(); return render(); }
  if ((b = at('[data-pause]'))) return fileAction('pause', b.dataset.pause);
  if ((b = at('[data-resume]'))) return fileAction('resume', b.dataset.resume);
  if ((b = at('[data-spk]')) && !editing) return renameSpeaker(b.dataset.spk);
  if ((b = at('[data-hf]'))) { hintFilter = b.dataset.hf; return renderHints(current()); }
  if ((b = at('[data-mv-up],[data-mv-down]'))) { const up = 'mvUp' in b.dataset, k = +(up ? b.dataset.mvUp : b.dataset.mvDown), j = up ? k - 1 : k + 1; [mergeIds[k], mergeIds[j]] = [mergeIds[j], mergeIds[k]]; return drawMerge(); }
  if ((b = at('[data-hint]'))) { $(`#tvBody .seg[data-i="${b.dataset.hint}"]`)?.scrollIntoView({ block: 'center' }); return playFrom(+b.dataset.t); }
  if ((b = at('.ts')) && !editing) return playFrom(+b.dataset.t);
  if ((b = at('[data-exp]'))) return exportFiles([view.id], [b.dataset.exp], false);
  if ((b = at('[data-act]'))) ACTIONS[b.dataset.act]?.();
});
document.addEventListener('change', (e) => {
  const id = e.target.dataset.sel;
  if (id) { e.target.checked ? selected.add(id) : selected.delete(id); render(); }
  if (e.target.id === 'selAll') { shown().forEach(f => e.target.checked ? selected.add(f.id) : selected.delete(f.id)); render(); }
});

poll();
