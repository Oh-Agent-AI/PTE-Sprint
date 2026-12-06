/**
 * Canonicalise words so that differences in *writing convention* (not in what was said) never count as errors:
 *   - numbers: "30" ≡ "thirty", "10" ≡ "ten", "1st" ≡ "first", "%" ≡ "percent"
 *   - British/American spelling: "neighbours" ≡ "neighbors", "organise" ≡ "organize", "centre" ≡ "center"
 *   - common contractions: "it's" ≡ "it is" (expanded), "can't" ≡ "cannot"
 * Applied only to spoken-item matching (ASR text vs reference). WFD keeps exact spelling — spelling *is* the skill there.
 */

const ONES = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const ORD: Record<string, string> = { '1st': 'first', '2nd': 'second', '3rd': 'third', '4th': 'fourth', '5th': 'fifth', '10th': 'tenth', '20th': 'twentieth' };

/** 0–9999 → words. Larger numbers are left as digits (rare in PTE speaking items). */
export function numberToWords(n: number): string[] {
  if (!Number.isInteger(n) || n < 0 || n > 9999) return [String(n)];
  if (n < 20) return [ONES[n]];
  if (n < 100) return n % 10 ? [TENS[Math.floor(n / 10)], ONES[n % 10]] : [TENS[n / 10]];
  if (n < 1000) {
    const rest = n % 100;
    return [ONES[Math.floor(n / 100)], 'hundred', ...(rest ? numberToWords(rest) : [])];
  }
  // Years like 1990 are usually read "nineteen ninety"; plain thousands "two thousand".
  if (n >= 1100 && n < 2000 && n % 100 !== 0) return [...numberToWords(Math.floor(n / 100)), ...(n % 100 < 10 ? ['oh', ONES[n % 100]] : numberToWords(n % 100))];
  const rest = n % 1000;
  return [ONES[Math.floor(n / 1000)], 'thousand', ...(rest ? numberToWords(rest) : [])];
}

const CONTRACTIONS: Record<string, string[]> = {
  "it's": ['it', 'is'], "that's": ['that', 'is'], "there's": ['there', 'is'], "what's": ['what', 'is'], "here's": ['here', 'is'],
  "don't": ['do', 'not'], "doesn't": ['does', 'not'], "didn't": ['did', 'not'], "isn't": ['is', 'not'], "aren't": ['are', 'not'],
  "wasn't": ['was', 'not'], "weren't": ['were', 'not'], "won't": ['will', 'not'], "can't": ['cannot'], "couldn't": ['could', 'not'],
  "shouldn't": ['should', 'not'], "wouldn't": ['would', 'not'], "hasn't": ['has', 'not'], "haven't": ['have', 'not'],
  "i'm": ['i', 'am'], "you're": ['you', 'are'], "we're": ['we', 'are'], "they're": ['they', 'are'], "i've": ['i', 'have'],
  "we've": ['we', 'have'], "they've": ['they', 'have'], "i'll": ['i', 'will'], "we'll": ['we', 'will'], "they'll": ['they', 'will'],
  "you'll": ['you', 'will'], "let's": ['let', 'us'],
};

/** UK → US spelling, word-level exceptions plus suffix rules. */
const UK_US: Record<string, string> = {
  centre: 'center', centres: 'centers', theatre: 'theater', metre: 'meter', metres: 'meters', litre: 'liter', fibre: 'fiber',
  programme: 'program', programmes: 'programs', catalogue: 'catalog', dialogue: 'dialog', analogue: 'analog',
  grey: 'gray', tyre: 'tire', tyres: 'tires', cheque: 'check', jewellery: 'jewelry', aluminium: 'aluminum', plough: 'plow',
  enrol: 'enroll', enrolment: 'enrollment', fulfil: 'fulfill', skilful: 'skillful', practise: 'practice', defence: 'defense',
  offence: 'offense', licence: 'license', ageing: 'aging', judgement: 'judgment', mould: 'mold', manoeuvre: 'maneuver',
  travelled: 'traveled', travelling: 'traveling', traveller: 'traveler', cancelled: 'canceled', cancelling: 'canceling',
  modelling: 'modeling', labelled: 'labeled', fuelled: 'fueled', counselling: 'counseling',
  paediatric: 'pediatric', anaemia: 'anemia', oesophagus: 'esophagus', encyclopaedia: 'encyclopedia',
};
// Words ending in -our that are NOT British spellings.
const OUR_KEEP = new Set(['our', 'four', 'hour', 'hours', 'pour', 'tour', 'tours', 'your', 'flour', 'sour', 'detour', 'contour', 'devour', 'scour', 'ours', 'yours']);
const ISE_KEEP = new Set(['rise', 'wise', 'raise', 'arise', 'praise', 'noise', 'poise', 'promise', 'premise', 'expertise', 'exercise', 'advise', 'devise', 'revise', 'supervise', 'televise', 'surprise', 'compromise', 'enterprise', 'merchandise', 'otherwise', 'likewise', 'clockwise', 'concise', 'precise', 'despise', 'disguise', 'chastise', 'excise', 'incise', 'comprise', 'improvise', 'demise', 'cruise', 'bruise', 'paradise', 'treatise', 'franchise']);

export function ukToUs(w: string): string {
  if (UK_US[w]) return UK_US[w];
  // colour→color, neighbours→neighbors, behaviour→behavior, favourite→favorite
  const our = w.match(/^(.+?)our(s|ed|ing|ite|ites|able|ful|er|ers|hood|hoods|ly)?$/);
  if (our && !OUR_KEEP.has(w) && our[1].length >= 2) return `${our[1]}or${our[2] ?? ''}`;
  // organise→organize, realisation→realization (not "exercise", "advise"…)
  const ise = w.match(/^(.{3,})is(e|es|ed|ing|ation|ations|er|ers)$/);
  if (ise && !ISE_KEEP.has(`${ise[1]}ise`)) return `${ise[1]}iz${ise[2]}`;
  const yse = w.match(/^(.+)ys(e|es|ed|ing)$/);
  if (yse && /(anal|paral|catal|dial)$/.test(yse[1])) return `${yse[1]}yz${yse[2]}`;
  return w;
}

/**
 * Expand one raw token into canonical tokens. Numbers expand to several words, so callers must
 * normalise the reference with the same function to keep alignments comparable.
 */
export function canonical(token: string): string[] {
  const t = token.toLowerCase();
  if (CONTRACTIONS[t]) return CONTRACTIONS[t];
  if (ORD[t]) return [ORD[t]];
  if (/^\d+(st|nd|rd|th)$/.test(t)) return numberToWords(parseInt(t, 10)).concat([]).map((w, i, a) => (i === a.length - 1 ? ordinalOf(w) : w));
  if (/^\d+$/.test(t)) return numberToWords(Number(t));
  return [ukToUs(t)];
}

function ordinalOf(w: string): string {
  const irregular: Record<string, string> = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
  if (irregular[w]) return irregular[w];
  if (w.endsWith('y')) return `${w.slice(0, -1)}ieth`;
  return `${w}th`;
}

/** Split ("%" → "percent", "1,500" → "1500"), then canonicalise every token. */
export function normalizeForSpeech(s: string): string[] {
  const raw = s
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/(\d),(\d{3})/g, '$1$2')
    .replace(/%/g, ' percent ')
    .replace(/[^a-z0-9' -]+/g, ' ')
    .replace(/-/g, ' ')
    .split(/\s+/)
    .map((w) => w.replace(/^'+|'+$/g, ''))
    .filter(Boolean);
  return raw.flatMap(canonical);
}
