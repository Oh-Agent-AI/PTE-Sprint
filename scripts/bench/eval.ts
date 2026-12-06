/**
 * Evaluate spoken-item content scoring against ground truth.
 *   vite-node scripts/bench/eval.ts -- /tmp/ptebench [--verbose]
 * Ground truth content = fraction of reference words actually spoken (in order), computed with the same
 * aligner on the *spoken script*, so the only error source measured is ASR + scoring normalisation.
 * Metrics:
 *   MAE           |predicted content − true content|
 *   word P/R      for "missed word" flags vs. truly missed words (did we blame the learner correctly?)
 *   false-miss    words flagged missing that were actually said (unfair penalties)
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getQuestion } from '../../src/exams/pte-academic/bank';
import { scoreAttempt } from '../../src/assessment/score';
import { alignWords } from '../../src/assessment/text';
import { normalizeForSpeech } from '../../src/assessment/normalize';

const dir = process.argv.find((a, i) => i > 1 && !a.startsWith('--')) ?? '/tmp/ptebench';
const verbose = process.argv.includes('--verbose');
const skipVoices = (process.argv.find((a) => a.startsWith('--skip='))?.slice(7) ?? '').split(',').filter(Boolean);
const corpusAll: { id: string; qid: string; type: string; voice: string; variant: string; spoken: string[] }[] = JSON.parse(readFileSync(join(dir, 'corpus.json'), 'utf8'));
const corpus = corpusAll.filter((c) => !skipVoices.some((v) => c.voice.startsWith(v)));
const asr = new Map<string, { text?: string; segments?: { w: string; conf: number }[] }>();
for (const line of readFileSync(join(dir, 'asr.jsonl'), 'utf8').trim().split('\n')) {
  const j = JSON.parse(line); asr.set(j.id, j.r);
}

/** Reference positions that were matched in an alignment of ref vs hyp. */
function matchedRefIdx(ref: string[], hyp: string[]): Set<number> {
  const ops = alignWords(ref, hyp);
  const s = new Set<number>(); let i = 0;
  for (const o of ops) { if (o.op === 'match') s.add(i); if (o.op !== 'ins') i++; }
  return s;
}

/** Only count blame for outcomes that actually asserted content (untrusted transcripts blame nobody). */
const r0 = (o: { verification_status: string }) => o.verification_status === 'verified';
type Row = { status: string; id: string; voice: string; variant: string; truth: number; pred: number | null; fm: number; tm: number; pm: number; hyp: string };
const rows: Row[] = [];
for (const c of corpus) {
  const q = getQuestion(c.qid);
  const r = asr.get(c.id)!;
  const ref = normalizeForSpeech(q.text);
  const truthSaid = matchedRefIdx(ref, normalizeForSpeech(c.spoken.join(' ')));
  const truth = truthSaid.size / ref.length;
  const o = scoreAttempt({
    session_id: 'b', question: q, now: 0,
    answer: { attempt_id: c.id, itemIndex: 0, questionId: q.id, type: q.type, answer: { kind: 'audio', recordingId: 'x', durationMs: 5000, endedBy: 'silence' }, submittedAt: 0, answeringMs: 5000, assistance: [] },
    audio: { durationMs: 5000, onsetMs: 300, voicedRatio: 0.85, longPauses: 0, peakLevel: 0.5, speechLevel: 0.2 },
    transcript: { text: r.text ?? '', source: 'speech_recognition', engine: 'bench', wordConfidences: r.segments?.map((s) => s.conf), wordTimings: r.segments as never },
  });
  const pred = o.metrics.find((m) => m.key === 'content_ratio')?.value ?? null;
  // Which reference words does the scorer consider said? Prefer the scorer's own alignment.
  let predSaid = new Set<number>();
  if (o.alignment) { let i = 0; for (const op of o.alignment) { if (op.op === 'match' || op.op === 'near') predSaid.add(i); if (op.op !== 'ins') i++; } }
  let fm = 0, tm = 0, pm = 0; // false-missing, true-missing, predicted-missing
  for (let i = 0; i < ref.length; i++) {
    const said = truthSaid.has(i), predOk = predSaid.has(i);
    if (r0(o) && !predOk) pm++;
    if (r0(o) && !said) tm++;
    if (r0(o) && !predOk && said) fm++;
  }
  rows.push({ status: o.verification_status, id: c.id, voice: c.voice.split(' ')[0], variant: c.variant, truth, pred, fm, tm, pm, hyp: r.text ?? '' });
}

function summary(rs: Row[]) {
  const valid = rs.filter((r) => r.pred != null);
  const mae = valid.reduce((a, r) => a + Math.abs(r.pred! - r.truth), 0) / Math.max(1, valid.length);
  const bias = valid.reduce((a, r) => a + (r.pred! - r.truth), 0) / Math.max(1, valid.length);
  const pm = rs.reduce((a, r) => a + r.pm, 0), fm = rs.reduce((a, r) => a + r.fm, 0), tm = rs.reduce((a, r) => a + r.tm, 0);
  const tp = pm - fm;
  const untrusted = rs.filter((r) => r.pred == null).length;
  return { n: rs.length, scored: valid.length, untrusted, mae: +mae.toFixed(3), bias: +bias.toFixed(3), missPrecision: pm ? +(tp / pm).toFixed(3) : 1, missRecall: tm ? +(tp / tm).toFixed(3) : 1, falseMissWords: fm };
}

const out: Record<string, unknown> = { overall: summary(rows) };
for (const k of ['voice', 'variant'] as const) {
  for (const v of [...new Set(rows.map((r) => r[k]))]) out[`${k}:${v}`] = summary(rows.filter((r) => r[k] === v));
}
console.table(out);
if (verbose) {
  for (const r of rows.filter((x) => x.fm > 0).slice(0, 40)) console.log(`${r.id}  fm=${r.fm}  truth=${r.truth.toFixed(2)} pred=${r.pred}  hyp="${r.hyp}"`);
}
