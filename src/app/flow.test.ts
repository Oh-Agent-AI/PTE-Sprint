/**
 * Service-level integration (fake IndexedDB): strict RS baseline → targeted retest on first-seen items → scoring →
 * Evidence Policy → Review projection → Sprint outcome; with duplicate scoring, rescore, crash reconcile.
 */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../storage/db';
import * as rt from '../exam-core/session';
import type { ExamSession } from '../exam-core/types';
import { __setSpokenEvidence, evidenceProjection, exposureIndex, exposureRecords, latestSprintOutcome, reconcile, rescoreWithSelfCheck, scoreSession } from './services';
import { buildBlueprint } from './blueprints';
import { createPlan } from '../sprint/assessment';
import { DEFAULT_TRIAL } from '../config/trial';
import { getQuestion } from '../exams/pte-academic/bank';

const good = { durationMs: 5000, onsetMs: 600, voicedRatio: 0.8, longPauses: 0, peakLevel: 0.4, speechLevel: 0.1 };
/** Virtual learner: says the first `ratio` of each reference sentence. */
let sayRatio = 0.6;
__setSpokenEvidence(async (ans) => {
  const words = getQuestion(ans.questionId).text.replace(/[.,]/g, '').split(' ');
  const said = words.slice(0, Math.round(words.length * sayRatio)).join(' ');
  return { audio: good, transcript: { text: said, source: 'speech_recognition', engine: 'test', wordConfidences: said.split(' ').map(() => 0.95) } };
});

let clock = 1_000_000;
async function commit(cur: ExamSession, tr: rt.Transition) {
  const idx = Object.keys(tr.session.exposedAt ?? {}).map(Number).filter((i) => cur.exposedAt?.[i] == null);
  return db.commitTransition({ session: tr.session, events: tr.events, expectedRevision: cur.revision ?? 0, holder: 'w', exposures: exposureRecords(tr.session, idx, tr.session.sequence) });
}
async function runStrictRs(role: 'baseline' | 'retest', planId: string, targetReviewId?: string): Promise<ExamSession> {
  const exposure = await exposureIndex();
  const { blueprint, shortfall } = buildBlueprint({ kind: role === 'baseline' ? 'baseline' : 'retest', counts: { RS: 3 }, exposure, requireUnseen: true, pool: 'assessment', band: 'rs-12-16', assessment: { planId, role, targetReviewId, targetSkill: 'speaking.content' } });
  expect(shortfall).toEqual({});
  let s = rt.createSession(blueprint, 'strict', 'u', clock);
  await db.createSession(s);
  s = (await db.getSession(s.id))!;
  s = await commit(s, rt.start(s, clock));
  for (let i = 0; i < 3; i++) {
    clock += 3000; s = await commit(s, rt.tick(s, clock));
    clock += 4000; s = await commit(s, rt.audioCompleted(s, clock, { index: i, attemptId: s.attemptIds[i] }));
    const rec = `rec-${s.id}-${i}`;
    await db.saveRecording(rec, new Blob([new Uint8Array([1])]), { sessionId: s.id, attemptId: s.attemptIds[i], mime: 'audio/webm', createdAt: clock });
    clock += 5000; s = await commit(s, rt.submit(s, i, { kind: 'audio', recordingId: rec, durationMs: 5000, endedBy: 'silence' }, clock));
    clock += 500; s = await commit(s, rt.next(s, clock));
  }
  expect(s.status).toBe('completed');
  return s;
}

describe('E05/E06/E09/E10 service flow', () => {
  beforeEach(async () => { await db.wipe(); });
  it('baseline → targeted retest → outcome; duplicate scoring and rescore are idempotent/revisioned', async () => {
    const plan = createPlan({ sprintId: null, protocol: DEFAULT_TRIAL.rs, trialVersion: DEFAULT_TRIAL.version, now: clock });
    await db.putRow('plans', plan);

    sayRatio = 0.6;
    const b = await runStrictRs('baseline', plan.id);
    await Promise.all([scoreSession(b), scoreSession(b)]); // duplicate trigger (completion + reconcile race)
    expect((await db.listOutcomes()).length).toBe(3);
    const reviews = await db.listReviews();
    expect(reviews.length).toBeGreaterThan(0);
    const target = reviews.find((r) => r.type === 'RS')!;

    sayRatio = 1.0;
    const r = await runStrictRs('retest', plan.id, target.id);
    // Retest items are first-seen and from other families than the baseline.
    const bq = new Set(Object.values(b.answers).map((a) => getQuestion(a.questionId).familyId));
    expect(Object.values(r.answers).every((a) => !bq.has(getQuestion(a.questionId).familyId))).toBe(true);
    await scoreSession(r);

    const out = (await latestSprintOutcome(plan.id))!;
    expect(out.baseline.valid).toBe(3);
    expect(out.retest.valid).toBe(3);
    expect(out.improvementStatus).toBe('met_and_improved');
    const rev = (await db.listReviews()).find((x) => x.id === target.id)!;
    expect(rev.independentRetests).toHaveLength(3);
    expect(rev.status).toBe('improved');
    // Retest attempts do not create their own reviews and are not attributed to the other baseline reviews.
    const others = (await db.listReviews()).filter((x) => x.id !== target.id);
    expect(others.every((x) => x.independentRetests.length === 0)).toBe(true);

    // E10: self-check revision of one retest attempt → that metric loses retest eligibility → verdict revised.
    const att = Object.values(r.answers)[0].attempt_id;
    await rescoreWithSelfCheck(r, att, 'the');
    const out2 = (await latestSprintOutcome(plan.id))!;
    expect(out2.revision).toBe(out.revision + 1);
    expect(out2.retest.valid).toBe(2);
    expect(out2.retest.excluded[0].reasons).toContain('SELF_CHECK');
    expect(out2.improvementStatus).toBe('insufficient_evidence');
    expect(out2.changedConclusion).toBe(true);
    const outcomes = await db.listOutcomes();
    expect(outcomes.filter((o) => o.attempt_id === att).map((o) => o.revision).sort()).toEqual([1, 2]); // history kept
    const proj = await evidenceProjection();
    expect(proj.evidence.filter((e) => e.attemptId === att && e.metricId === 'rs.ordered_match')[0].reasons.retest).toContain('SELF_CHECK');
  });

  it('E09 crash: orphan temp media collected, unscored answers re-queued, no duplicates', async () => {
    const plan = createPlan({ sprintId: null, protocol: DEFAULT_TRIAL.rs, trialVersion: DEFAULT_TRIAL.version, now: clock });
    await db.putRow('plans', plan);
    const b = await runStrictRs('baseline', plan.id);
    // Crash before scoring + a temp recording written but never committed.
    await db.saveRecording('orphan', new Blob([new Uint8Array([9])]), { sessionId: b.id, attemptId: 'att_x', mime: 'audio/webm', createdAt: 0 });
    const r1 = await reconcile();
    expect(r1.orphanRecordings).toBe(1);
    expect(r1.rescored).toBe(3);
    const r2 = await reconcile();
    expect(r2).toEqual({ orphanRecordings: 0, rescored: 0 });
    expect((await db.listOutcomes()).length).toBe(3);
    expect(await db.getRecording('orphan')).toBeUndefined();
  });

  it('E06 pool exhaustion: after 5 groups (15 items) the band is exhausted', async () => {
    const plan = createPlan({ sprintId: null, protocol: DEFAULT_TRIAL.rs, trialVersion: DEFAULT_TRIAL.version, now: clock });
    for (let k = 0; k < 5; k++) await runStrictRs(k === 0 ? 'baseline' : 'retest', plan.id);
    const { shortfall } = buildBlueprint({ kind: 'retest', counts: { RS: 3 }, exposure: await exposureIndex(), requireUnseen: true, pool: 'assessment', band: 'rs-12-16' });
    expect(shortfall.RS).toBe(3);
  });
});
