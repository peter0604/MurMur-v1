// Tests the seam joining in worker.js (joinPieces) on real seams from the benchmark.
// Usage: node test/join.test.js
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'worker.js'), 'utf8');
const grab = (name) => { const i = src.indexOf('function ' + name); let d = 0, j = src.indexOf('{', i); for (; j < src.length; j++) { if (src[j] === '{') d++; if (src[j] === '}' && !--d) break; } return src.slice(i, j + 1); };
const joinPieces = new Function(grab('lev') + '\n' + grab('joinPieces') + '\nreturn joinPieces;')();
const S = (text, start = 0, end = 1) => ({ start, end, text });
const txt = (segs) => segs.map(s => s.text).join(' | ');
const cases = [
  ['tail that only repeats', [S('a picture of the first bean particle going all the way around the LHC,')], [S('all the way around the LHC.')], 'b',
    'a picture of the first bean particle going all the way around the LHC,'],
  ['head with a one-word slip (IHC/LHC)', [S('colliding with a piece of the IHC deliberately.')], [S('with a piece of the LHC deliberately and showering')], 'a',
    'colliding | with a piece of the LHC deliberately and showering'],
  ['tail repeating a long stretch, then new words', [S('So minus 271 degrees, colder than the space between the stars, those wires can take that current.')],
    [S('is colder than the space between the stars, those wires can take that current. In one of the joints between over 9,000 pairs of magnets')], 'b',
    'So minus 271 degrees, colder than the space between the stars, those wires can take that current. | In one of the joints between over 9,000 pairs of magnets'],
  ['no overlap: keep both', [S('so nothing if not ambitious.')], [S('This is the machine below Geneva.')], 'b',
    'so nothing if not ambitious. | This is the machine below Geneva.'],
  ['short common word is not a repeat', [S('we took them out of the')], [S('the magnets were fixed')], 'b',
    'we took them out of the | the magnets were fixed'],
];
let bad = 0;
for (const [name, a, b, trim, want] of cases) { const got = txt(joinPieces(a, b, trim)); if (got !== want) { bad++; console.log(`FAIL ${name}\n  got:  ${got}\n  want: ${want}`); } }
console.log(`${cases.length - bad}/${cases.length} seam cases pass`); if (bad) process.exit(1);

// loop trimming
const trimLoops = new Function(grab('trimLoops') + '\nreturn trimLoops;')();
const loops = [
  ['the treaty was drafted by Metternich, Metternich, Metternich, Metternich, and Metternich, and', 'the treaty was drafted by Metternich, and Metternich, and'],
  ['no, no, no, no, no, that is wrong', 'no, that is wrong'],
  ['it is very, very important', 'it is very, very important'],
  ['None of us are free until all of us are free.', 'None of us are free until all of us are free.'],
  ['thank you thank you thank you thank you so much', 'thank you so much'],
  ['the first treaty the first treaty, he said', 'the first treaty the first treaty, he said'],
];
let lb = 0;
for (const [i, want] of loops) { const got = trimLoops(i); if (got !== want) { lb++; console.log(`FAIL loop\n  got:  ${got}\n  want: ${want}`); } }
console.log(`${loops.length - lb}/${loops.length} loop cases pass`); if (lb) process.exit(1);
