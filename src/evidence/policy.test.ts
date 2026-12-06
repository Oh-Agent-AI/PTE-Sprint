import { describe, expect, it } from 'vitest';
import * as rt from '../exam-core/session';
import type { Blueprint, ExamSession, SubmittedAnswer } from '../exam-core/types';
import type { VerifiedOutcome } from '../assessment/types';
import { classifyAttempt, priorExposureFor, type ReasonCode } from './policy';
import { emptyExposure, exposureFromQuestions, getQuestion } from '../exams/pte-academic/bank';

const T0 = 1_000_000;
const bp = (qid: string, extra: Partial<Blueprint> = {}): Blueprint => ({ id: 'bp', title: 't', kind: 'retest', items: [{ index: 0, questionId: qid, questionVersion: 1, type: getQuestion(qid).type }], pool: getQuestion(qid).pool, ...extra });

function rsSession(qid = 'rs-013', mode: 'strict' | 'practice' = 'strict', opts: { timeScale?: number } = {}): ExamSession {
  let s = rt.createSession(bp(qid), mode, 'u', T0, opts);
  s = rt.start(s, T0).session;
  s = rt.tick(s, T0 + 3000).session;
  s = rt.audioCompleted(s, T0 + 7000).session;
  return s;
}
function submit(s: ExamSession, assistance: string[] = [], endedBy: 'silence' | 'device_error' = 'silence') {
  return rt.submit(s, 0, { kind: 'audio', recordingId: endedBy === 'device_error' ? null : 'rec', durationMs: 5000, endedBy }, T0 + 12000, assistance).session;
}
const outcome = (s: ExamSession, over: Partial<VerifiedOutcome> = {}): VerifiedOutcome => ({
  id: 'o1', attempt_id: s.answers[0].attempt_id, session_id: s.id, question_id: `${s.answers[0].questionId}@v1`, item_type: 'RS', revision: 1,
  evidence_refs: ['recording:rec', 'transcript:macos-analyzer'], practice_score: 0.7, rubric_version: 'r', evaluator_version: 'e', confidence: 'high',
  verification_status: 'verified', invalid_reason: null, errors: [], created_at: T0,
  metrics: [{ key: 'ordered_match', label: '', value: 0.75, unit: 'ratio' }, { key: 'content_ratio', label: '', value: 0.75, unit: 'ratio' }, { key: 'fluency_index', label: '', value: 0.9, unit: 'ratio' }, { key: 'onset_ms', label: '', value: 600, unit: 'ms' }],
  ...over,
});
const cls = (s: ExamSession, o?: VerifiedOutcome, prior = emptyExposure()) => classifyAttempt({ session: s, answer: s.answers[0] as SubmittedAnswer, outcome: o, priorExposure: prior });
const content = (c: ReturnType<typeof cls>) => c.evidence.find((e) => e.metricId === 'rs.ordered_match');

describe('H2 Evidence Policy', () => {
  it('clean strict first-seen attempt: eligible for all uses, per metric', () => {
    const s = submit(rsSession());
    const c = cls(s, outcome(s));
    expect(content(c)!.applicability).toEqual({ diagnosis: true, baseline: true, retest: true });
    expect(c.evidence.map((e) => e.skillId).sort()).toEqual(['exam.time_management', 'speaking.content', 'speaking.fluency']);
    expect(content(c)!.value).toBe(0.75); // the metric, not the composite practice score
  });
  const cases: [string, () => ReturnType<typeof cls>, ReasonCode][] = [
    ['practice mode', () => { const s = submit(rsSession('rs-013', 'practice')); return cls(s, outcome(s)); }, 'PRACTICE_MODE'],
    ['assisted', () => { const s = submit(rsSession('rs-013', 'practice'), ['replay']); return cls(s, outcome(s)); }, 'ASSISTED'],
    ['seen item', () => { const s = submit(rsSession()); return cls(s, outcome(s), exposureFromQuestions([getQuestion('rs-013')])); }, 'SEEN_ITEM'],
    ['learning pool', () => { const s = submit(rsSession('lrs-003')); return cls(s, outcome(s)); }, 'LEARNING_POOL'],
    ['self check', () => { const s = submit(rsSession()); return cls(s, outcome(s, { revision: 2, evidence_refs: ['transcript:self_check'], confidence: 'low' })); }, 'SELF_CHECK'],
    ['asr untrusted', () => { const s = submit(rsSession()); return cls(s, outcome(s, { errors: [{ code: 'transcript_unavailable', skill: 'speaking.content', fact: '' }] })); }, 'ASR_LOW_CONFIDENCE'],
    ['audio failure', () => { let s = rt.start(rt.createSession(bp('rs-013'), 'strict', 'u', T0), T0).session; s = rt.tick(s, T0 + 3000).session; s = rt.audioFailed(s, T0 + 9000, 'watchdog').session; s = submit(s); return cls(s, outcome(s)); }, 'AUDIO_INVALID'],
  ];
  for (const [name, make, code] of cases) {
    it(`excludes ${name} from baseline/retest with ${code}`, () => {
      const c = make();
      const e = content(c)!;
      expect(e.applicability.retest).toBe(false);
      expect(e.reasons.retest).toContain(code);
      if (code !== 'ASR_LOW_CONFIDENCE') expect(e.applicability.diagnosis).toBe(true);
    });
  }
  it('debug timing excludes from every use (DEBUG)', () => {
    const s = submit(rsSession('rs-013', 'strict', { timeScale: 0.1 }));
    const e = content(cls(s, outcome(s)))!;
    expect(e.applicability).toEqual({ diagnosis: false, baseline: false, retest: false });
    expect(e.reasons.diagnosis).toContain('DEBUG');
  });
  it('pending and failed evaluations produce no evidence but a reason', () => {
    const s = submit(rsSession());
    expect(cls(s).reasons.retest).toContain('PENDING');
    expect(cls(s, outcome(s, { verification_status: 'failed', metrics: [], practice_score: null })).reasons.retest).toContain('EVALUATION_FAILED');
    expect(cls(s).evidence).toHaveLength(0);
  });
  it('interrupted strict item and device error are excluded', () => {
    let s = rt.start(rt.createSession(bp('rs-013'), 'strict', 'u', T0), T0).session;
    s = rt.tick(s, T0 + 3000).session; s = rt.audioCompleted(s, T0 + 7000).session;
    s = rt.resume(s, T0 + 9000).session; // crash while recording
    const c = cls(s, outcome(s, { verification_status: 'failed', metrics: [], practice_score: null, invalid_reason: '录音设备异常或会话中断，本题无法评估。' }));
    expect(c.reasons.retest).toEqual(expect.arrayContaining(['INTERRUPTED']));
  });
  it('legacy sessions (no revision) are UNKNOWN_PROVENANCE for baseline/retest but usable for diagnosis', () => {
    const s = submit(rsSession());
    const legacy = { ...s, revision: undefined };
    const e = content(cls(legacy, outcome(s)))!;
    expect(e.reasons.retest).toContain('UNKNOWN_PROVENANCE');
    expect(e.applicability.diagnosis).toBe(true);
  });
  it('prior exposure excludes the session itself and later exposures', () => {
    const xs = [{ questionId: 'rs-013', familyId: 'fam-rs-013', textHash: 'h', sourceId: 'S1', firstExposedAt: 100 }, { questionId: 'rs-014', familyId: 'fam-rs-014', textHash: 'h2', sourceId: 'S0', firstExposedAt: 50 }];
    const p = priorExposureFor('S1', 100, xs, () => undefined);
    expect([...p.questionIds]).toEqual(['rs-014']);
  });
});
