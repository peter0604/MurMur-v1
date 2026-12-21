// Checks the exam-hint patterns in app.js against sentences that should and should not be flagged.
// Usage: node test/hints.test.js [another file with the same patterns]
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(process.argv[2] || path.join(__dirname, '..', 'app.js'), 'utf8');
const block = src.slice(src.indexOf('const HINTS = ['), src.indexOf('];', src.indexOf('const HINTS = [')) + 2);
const HINTS = new Function(block + '; return HINTS;')();
const tagOf = (s) => (HINTS.find(h => h.re.test(s)) || {}).tag || null;

const cases = [
  // [sentence, expected tag or null]
  ['This will be on the final, so study it.', 'Exam'],
  ['Expect a question like this on the exam.', 'Exam'],
  ['We will be on the topic of sovereignty next week.', null],
  ['This is important, write it down.', 'Key point'],
  ["It's important to remember who signed it.", 'Key point'],
  ['The most important factor was trade.', 'Key point'],
  ['Egypt was an important country in the region.', null],
  ['Prussia became important after the war.', null],
  ['Pay attention to the next slide.', 'Key point'],
  ['There are three types of regimes.', 'List'],
  ['Realism is defined as a theory of power.', 'Definition'],
  ['In 1648, the Peace of Westphalia ended the war.', 'Date'],
  ['The war lasted from 1914 to 1918.', 'Date'],
  ['Between 1945 and 1989 the world was bipolar.', 'Date'],
  ['By the 1990s the Cold War was over.', 'Date'],
  ['In the early 1800s Europe changed.', 'Date'],
  ['The party won in 2015 with a small margin.', 'Date'],
  ['The army had 2000 soldiers.', null],
  ['In 2000 people moved to the cities.', null],
  ['About 1500 students signed up.', null],
  ['It was 1999 dollars, which is a lot.', null],
  ['That was around 1600 years ago.', null],
  ['Room 1612 is where we meet.', null],
  ['So what is sovereignty?', 'Question'],
];
let bad = 0;
for (const [s, want] of cases) { const got = tagOf(s); if (got !== want) { bad++; console.log(`FAIL  got ${got}, want ${want}: ${s}`); } }
console.log(`${cases.length - bad}/${cases.length} hint cases pass`);
process.exit(bad ? 1 : 0);
