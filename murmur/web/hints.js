// Exam hints: moments the lecturer flags (exam mentions, key points, lists, definitions, dates, framing questions).
export const HINTS = [
  { tag: 'Exam', re: /\b(exams?|final exam|finals|midterms?|quiz(?:zes)?|(?:on|for|in) the (?:test|final)|be (?:tested|asked) (?:on|about)|test you on|your grade|graded)\b/i },
  // "important" alone describes content ("an important country"); flag it only when the lecturer stresses it
  { tag: 'Key point', re: /\b((?:very|really|most|extremely|super|particularly|especially|so) important|(?:this|that|it)(?: is|['’]s) important|important (?:point|thing|idea|concept|question|lesson|to (?:know|remember|understand|note|notice|see))|crucial|essential|key (?:point|concept|idea|term|question|issue|factor)|main (?:point|idea|argument|thesis|reason)|the bottom line|pay attention|the point (?:is|here is)|i want to (?:indicate|emphasi[sz]e|stress|point out|underline|highlight)|(?<!\bI )remember (?:this|that)(?! when)|don'?t forget|make sure (?:you|that you)|you (?:need|have|must|should) (?:to )?(?:know|understand|remember)|write (?:this|that|it) down|keep (?:this |that )?in mind|in (?:summary|conclusion)|to sum (?:it )?up|the lesson (?:is|here))/i },
  { tag: 'List', re: /\b((?:two|three|four|five|six|several|main) (?:stages|types|kinds|reasons|factors|phases|periods|elements|principles|levels|categories|ways|aspects|pillars|schools|approaches|causes|features|theories|models|camps|blocs|options)|first of all|firstly|secondly|thirdly)\b/i },
  { tag: 'Definition', re: /\b(is defined as|the definition of|we define|we call (?:this|it|that)|what we (?:call|mean by)|is called|(?:is |are )?known as|refers to|^meaning|coined (?:the|this)|the (?:term|concept) of)\b/i },
  // a year only after a time word ("in 1648", "between 1914 and 1918") or as a decade ("the 1990s"), never a count ("in 2000 people")
  { tag: 'Date', re: /\b(?:(?:in|since|by|until|till|from|after|before|around|circa|during|between|year|early|late|mid)[\s-]+(?:the\s+)?(?:early\s+|late\s+|mid-?)?(?:1[5-9]\d\d|20\d\d)|(?:1[5-9]\d\d|20\d\d)s)\b(?!\s*(?:%|percent|people|persons|dollars|euros|shekels|pounds|soldiers|troops|votes|seats|members|students|times|years|km|kilometers|miles|words|pages)\b)/i },
  { tag: 'Question', re: /^(?:so,? )?(?:what is|what was|what are|what does|why did|why do|why is|why was|how did|how does|so what|so why|so how)\b[^?]*\?$/i },
];
export function findHints(segs) {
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
