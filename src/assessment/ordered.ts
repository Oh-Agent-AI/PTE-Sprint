/**
 * RS protocol metric (M2 §09): ordered content match = weighted longest common subsequence of normalised
 * reference and heard tokens, divided by reference length. Exact token = 1, sound-alike (possible ASR error) = 0.5.
 * Inserted words are reported separately and do not reduce the ratio.
 */
import { normalizeForSpeech } from './normalize';
import { soundsAlike } from './phonetic';

export const ORDERED_MATCH_VERSION = 'ordered-lcs-v1';

export function orderedMatch(reference: string, heard: string): { ratio: number; matched: number; refWords: number; inserted: number } {
  const ref = normalizeForSpeech(reference);
  const hyp = normalizeForSpeech(heard);
  const n = ref.length, m = hyp.length;
  if (n === 0) return { ratio: 0, matched: 0, refWords: 0, inserted: m };
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  const used: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = 1; i <= n; i++) {
    for (let j = 1; j <= m; j++) {
      const w = ref[i - 1] === hyp[j - 1] ? 1 : soundsAlike(ref[i - 1], hyp[j - 1]) ? 0.5 : 0;
      let best = dp[i - 1][j], u = used[i - 1][j];
      if (dp[i][j - 1] > best) { best = dp[i][j - 1]; u = used[i][j - 1]; }
      if (w > 0 && dp[i - 1][j - 1] + w > best) { best = dp[i - 1][j - 1] + w; u = used[i - 1][j - 1] + 1; }
      dp[i][j] = best; used[i][j] = u;
    }
  }
  const matched = dp[n][m];
  return { ratio: Math.round((matched / n) * 1000) / 1000, matched, refWords: n, inserted: Math.max(0, m - used[n][m]) };
}
