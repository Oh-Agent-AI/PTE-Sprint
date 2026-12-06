/**
 * Spoken-content matching (RA / RS): compare what the recognizer heard with the reference text.
 *
 * v2 rules (measured on scripts/bench):
 *  1. Normalise both sides (numbers ↔ words, UK ↔ US spelling, contractions) so writing conventions never count as errors.
 *  2. A substitution that *sounds alike* (heart/hard, staff/stuff) is an "uncertain" match worth half credit and is
 *     reported as possible mis-recognition, not as the learner's error.
 *  3. If the recognizer itself is unsure (low mean confidence or degenerate repetition), the transcript is untrusted:
 *     content is not scored and the learner is asked to self-check, instead of being blamed for "missing" words.
 */
import { normalizeForSpeech } from './normalize';
import { soundsAlike } from './phonetic';
import { alignWords, isFunctionWord, type AlignOp } from './text';

export const UNCERTAIN_CREDIT = 0.5;
/** Mean word confidence below this ⇒ transcript untrusted. Native-like speech measured ≥0.80, garbled ≤0.45. */
export const MIN_MEAN_CONF = 0.6;
/** Fraction of repeated tokens above this ⇒ degenerate transcript (e.g. "I, I, I, I"). */
export const MAX_REPETITION = 0.45;

export type ContentOp = AlignOp | { op: 'near'; ref: string; hyp: string };

export interface ContentResult {
  /** 0..1; null when the transcript is untrusted. */
  content: number | null;
  ops: ContentOp[];
  missedFunction: string[];
  missedContent: string[];
  substitutions: string[];
  uncertain: string[];
  extra: string[];
  meanConfidence: number | null;
  untrustedReason: string | null;
}

export function transcriptTrust(hypTokens: string[], confidences?: number[]): { mean: number | null; reason: string | null } {
  const confs = confidences?.filter((x) => x > 0) ?? [];
  const mean = confs.length ? confs.reduce((a, b) => a + b, 0) / confs.length : null;
  if (mean != null && mean < MIN_MEAN_CONF) return { mean, reason: `识别置信度过低（平均 ${Math.round(mean * 100)}%）` };
  if (hypTokens.length >= 6) {
    const rep = 1 - new Set(hypTokens).size / hypTokens.length;
    if (rep > MAX_REPETITION) return { mean, reason: '识别结果大量重复，疑似识别异常' };
  }
  return { mean, reason: null };
}

export function matchContent(reference: string, heard: string, confidences?: number[]): ContentResult {
  const ref = normalizeForSpeech(reference);
  const hyp = normalizeForSpeech(heard);
  const trust = transcriptTrust(hyp, confidences);
  const ops = repairAlignment(alignWords(ref, hyp));
  const res: ContentResult = { content: null, ops, missedFunction: [], missedContent: [], substitutions: [], uncertain: [], extra: [], meanConfidence: trust.mean, untrustedReason: trust.reason };
  let credit = 0;
  for (const o of ops) {
    if (o.op === 'match') credit += 1;
    else if (o.op === 'near') { credit += UNCERTAIN_CREDIT; res.uncertain.push(`${o.ref} ≈ ${o.hyp}`); }
    else if (o.op === 'del') (isFunctionWord(o.ref) ? res.missedFunction : res.missedContent).push(o.ref);
    else if (o.op === 'sub') res.substitutions.push(`${o.ref} → ${o.hyp}`);
    else res.extra.push(o.hyp);
  }
  if (!trust.reason) res.content = ref.length ? credit / ref.length : null;
  return res;
}

/**
 * Post-alignment repair for ASR segmentation artefacts. Levenshtein alignment has no notion of sound, so
 *   ref "often"      ↔ hyp "off and"      (one word heard as two)
 *   ref "who sleep"  ↔ hyp "whose …"      (two words heard as one)
 *   ref "tutorial"   ↔ hyp "tutorials" paired with the wrong neighbour
 * come out as del/ins/sub noise. We merge adjacent edit runs when their concatenation sounds alike.
 */
export function repairAlignment(raw: AlignOp[]): ContentOp[] {
  const ops: ContentOp[] = raw.map((o) => (o.op === 'sub' && soundsAlike(o.ref, o.hyp) ? { op: 'near', ref: o.ref, hyp: o.hyp } : o));
  const out: ContentOp[] = [];
  let i = 0;
  while (i < ops.length) {
    // Collect a maximal run of non-match ops.
    if (ops[i].op === 'match' || ops[i].op === 'near') { out.push(ops[i]); i++; continue; }
    let j = i;
    while (j < ops.length && ops[j].op !== 'match' && ops[j].op !== 'near') j++;
    out.push(...repairRun(ops.slice(i, j)));
    i = j;
  }
  return out;
}

function refOf(o: ContentOp): string | null { return o.op === 'ins' ? null : o.ref; }
function hypOf(o: ContentOp): string | null { return o.op === 'del' ? null : o.hyp; }

function repairRun(run: ContentOp[]): ContentOp[] {
  if (run.length < 2) return run;
  const refs = run.map(refOf).filter((x): x is string => x != null);
  const hyps = run.map(hypOf).filter((x): x is string => x != null);
  if (!refs.length || !hyps.length) return run;
  // Try pairing each ref word with a sound-alike hyp word (or concatenation of 2 hyp words), greedily, in order.
  const result: ContentOp[] = [];
  let h = 0;
  const usedHyp = new Set<number>();
  for (const r of refs) {
    let found = -1, span = 1;
    for (let k = h; k < hyps.length && found < 0; k++) {
      if (soundsAlike(r, hyps[k])) { found = k; span = 1; }
      else if (k + 1 < hyps.length && soundsAlike(r, hyps[k] + hyps[k + 1])) { found = k; span = 2; }
    }
    if (found >= 0) {
      for (let k = h; k < found; k++) { result.push({ op: 'ins', hyp: hyps[k] }); usedHyp.add(k); }
      const heard = hyps.slice(found, found + span).join(' ');
      result.push(heard === r ? { op: 'match', ref: r, hyp: heard } : { op: 'near', ref: r, hyp: heard });
      for (let k = found; k < found + span; k++) usedHyp.add(k);
      h = found + span;
    } else {
      result.push({ op: 'del', ref: r });
    }
  }
  for (let k = h; k < hyps.length; k++) if (!usedHyp.has(k)) result.push({ op: 'ins', hyp: hyps[k] });
  // Only accept the repair if it recovered something; otherwise keep the aligner's view (subs stay subs).
  const gained = result.filter((o) => o.op === 'near' || o.op === 'match').length;
  return gained > 0 ? result : run;
}
