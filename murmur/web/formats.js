// What a transcript looks like in each file format.
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const fmt = (s) => { s = Math.max(0, Math.floor(s || 0)); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(x).padStart(2, '0'); };
export const fmtDur = (s) => { s = Math.round(s || 0); const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return h ? h + 'h ' + m + 'm' : m ? m + 'm' + (x ? ' ' + x + 's' : '') : x + 's'; };
// right-to-left only when most letters are Hebrew/Arabic (a few Hebrew terms in an English lecture stay left-to-right)
export const rtlText = (t) => { const r = (t.match(/[\u0590-\u06ff]/g) || []).length, l = (t.match(/\p{L}/gu) || []).length; return l > 0 && r / l > 0.5; };
export const spk = (f, n) => (f.speakerNames && f.speakerNames[n]) || 'Speaker ' + n;

// Sections: a new one when the speaker changes, and at a pause once a section is long enough, so a lecture is not one
// endless paragraph. library.py makes the .txt files with the same rule (a test compares the two).
export function groups(f) {
  const out = [], segs = f.segments || [];
  segs.forEach((s, i) => {
    const prev = out.at(-1), pause = i ? s.start - segs[i - 1].end : 0, n = prev ? prev.segs.length : 0;
    if (!prev || (s.speaker && spk(f, s.speaker) !== spk(f, prev.speaker)) || (n > 6 && pause > 2.5) || (n > 11 && pause > 0.6) || n > 24) out.push({ speaker: s.speaker, start: s.start, segs: [] });
    out.at(-1).segs.push({ ...s, i });
  });
  return out;
}

const pad = (n, l = 2) => String(n).padStart(l, '0');
const stamp = (s, sep) => { const ms = Math.round(s * 1000); return pad(Math.floor(ms / 3600000)) + ':' + pad(Math.floor(ms / 60000) % 60) + ':' + pad(Math.floor(ms / 1000) % 60) + sep + pad(ms % 1000, 3); };
function plainSections(f, withTs) { return groups(f).map(sec => (withTs ? '[' + fmt(sec.start) + '] ' : '') + (sec.speaker ? spk(f, sec.speaker) + '\n' : '') + sec.segs.map(s => s.text).join(' ')); }
export const EXP = {
  txt: (f, ts) => f.name + '\n\n' + plainSections(f, ts).join('\n\n') + '\n',
  csv: (f) => '\ufeffstart,end,speaker,text\n' + f.segments.map(s => [stamp(s.start, '.'), stamp(s.end, '.'), s.speaker ? spk(f, s.speaker) : '', s.text].map(x => /[",\n]/.test(x) ? '"' + x.replace(/"/g, '""') + '"' : x).join(',')).join('\n') + '\n',
  srt: (f) => f.segments.map((s, i) => `${i + 1}\n${stamp(s.start, ',')} --> ${stamp(s.end, ',')}\n${s.speaker ? '[' + spk(f, s.speaker) + '] ' : ''}${s.text}\n`).join('\n'),
  vtt: (f) => 'WEBVTT\n\n' + f.segments.map(s => `${stamp(s.start, '.')} --> ${stamp(s.end, '.')}\n${s.speaker ? '<v ' + spk(f, s.speaker) + '>' : ''}${s.text}\n`).join('\n'),
  docx: async (f, ts) => {
    const rtl = rtlText(f.segments.map(s => s.text).join(' '));
    const P = (t, b, size) => `<w:p>${rtl ? '<w:pPr><w:bidi/></w:pPr>' : ''}<w:r><w:rPr>${b ? '<w:b/>' : ''}${rtl ? '<w:rtl/>' : ''}<w:sz w:val="${size || 22}"/></w:rPr><w:t xml:space="preserve">${esc(t)}</w:t></w:r></w:p>`;
    const body = P(f.name, true, 36) + groups(f).map(sec => (ts || sec.speaker ? P((ts ? '[' + fmt(sec.start) + '] ' : '') + (sec.speaker ? spk(f, sec.speaker) : ''), true) : '') + P(sec.segs.map(s => s.text).join(' '))).join('');
    const z = new window.JSZip();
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
      g.font = '30px system-ui, Arial, sans-serif';
      for (const para of (f.name + '\n\n' + text).split('\n')) { let cur = ''; for (const w of para.split(' ')) { const t = cur ? cur + ' ' + w : w; if (g.measureText(t).width > W - 200 && cur) { lines.push(cur); cur = w; } else cur = t; } lines.push(cur); }
      const per = Math.floor((H - 200) / 44);
      for (let p = 0; p * per < lines.length; p++) {
        g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); g.fillStyle = '#111'; g.font = '30px system-ui, Arial, sans-serif'; g.direction = rtl ? 'rtl' : 'ltr'; g.textAlign = rtl ? 'right' : 'left';
        lines.slice(p * per, (p + 1) * per).forEach((l, i) => g.fillText(l, rtl ? W - 100 : 100, 120 + i * 44));
        if (p) doc.addPage(); doc.addImage(c.toDataURL('image/jpeg', 0.85), 'JPEG', 0, 0, 595.28, 841.89);
      }
    }
    return doc.output('blob');
  },
};
export const safeName = (n) => n.replace(/[\\/:*?"<>|]+/g, '_').slice(0, 120) || 'transcript';
