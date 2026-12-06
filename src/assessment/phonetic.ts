/**
 * Lightweight "sounds alike" test for ASR confusions (heart/hard, staff/stuff, cost/course, batteries/"butt terries").
 * Used only to *soften* blame: a sound-alike mismatch is an uncertain match, never an error we assert.
 * Not a pronunciation model.
 */

/** Simplified consonant skeleton in the spirit of Metaphone: map letters to sound classes, drop vowels. */
export function soundKey(word: string): string {
  let w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return '';
  w = w
    .replace(/^kn|^gn|^pn|^wr/, (m) => m[1])
    .replace(/^x/, 's')
    .replace(/mb$/, 'm')
    .replace(/ph/g, 'f')
    .replace(/gh(?=[^aeiou]|$)/g, '')
    .replace(/ck/g, 'k')
    .replace(/sch/g, 'sk')
    .replace(/th/g, '0')
    .replace(/sh|ch|tio|tia|sio/g, 'X')
    .replace(/c(?=[iey])/g, 's')
    .replace(/[cq]/g, 'k')
    .replace(/dg(?=[eiy])/g, 'j')
    .replace(/g(?=[eiy])/g, 'j')
    .replace(/x/g, 'ks')
    .replace(/z/g, 's')
    .replace(/v/g, 'f')
    .replace(/w(?![aeiou])/g, '')
    .replace(/y(?![aeiou])/g, '')
    .replace(/h(?![aeiou])/g, '');
  const first = w[0];
  // Keep the first letter class (vowel-initial words stay distinguishable), drop other vowels.
  // Non-rhotic accents (UK/AU, and many learners taught British English) drop r before a consonant/word end.
  let rest = w.slice(1).replace(/r(?=[^aeiouy]|e?s?$)/g, '').replace(/[aeiouh]/g, '');
  // Voicing pairs collapse at word end (heart/hard, rice/rise).
  rest = rest.replace(/d$/, 't').replace(/b$/, 'p').replace(/g$/, 'k');
  // Collapse doubles.
  return (first.replace(/[aeiou]/, 'A') + rest).replace(/(.)\1+/g, '$1');
}

function lev(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return dp[a.length][b.length];
}

/**
 * True when `heard` is plausibly an ASR mis-hearing of `ref` rather than a different word the learner chose.
 * Requires a close sound skeleton AND reasonable spelling similarity, so real substitutions
 * (submit→send, popular→common) are still reported.
 */
export function soundsAlike(ref: string, heard: string): boolean {
  if (ref === heard) return true;
  if (ref.length <= 2 || heard.length <= 2) return false; // too short to judge (a/the/in)
  const ka = soundKey(ref), kb = soundKey(heard);
  const keyDist = lev(ka, kb);
  const spell = lev(ref, heard) / Math.max(ref.length, heard.length);
  if (ka === kb) return spell <= 0.6;
  // Inflection dropped/added by ASR or learner accent: temperature/temperatures, reduce/reduced.
  const stem = (x: string) => x.replace(/(es|s|ed|d)$/, '');
  if (stem(ref) === stem(heard) || stem(ref) === heard || ref === stem(heard)) return true;
  return keyDist <= 1 && Math.max(ka.length, kb.length) >= 2 && spell <= 0.5;
}
