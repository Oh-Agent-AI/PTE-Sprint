import { describe, expect, it } from 'vitest';
import type { VerifiedOutcome } from '../assessment/types';
import { applyAttempt, itemsFromOutcome, projectReview, reopen, type RetestFact } from './items';
import type { SkillEvidence } from '../evidence/policy';

const outcome = (score: number): VerifiedOutcome => ({
  id: 'o', attempt_id: 'a0', session_id: 's', question_id: 'wfd-001@v1', item_type: 'WFD', revision: 1, evidence_refs: [], metrics: [],
  practice_score: score, rubric_version: 'r', evaluator_version: 'e', confidence: 'high', verification_status: 'verified', invalid_reason: null,
  errors: score < 1 ? [{ code: 'missed_function_word', skill: 'listening.recall', fact: 'x' }] : [], created_at: 0,
});

describe('review lifecycle', () => {
  it('creates an item only for weak attempts', () => {
    expect(itemsFromOutcome(outcome(0.9), 'WFD', 0)).toHaveLength(0);
    const [it0] = itemsFromOutcome(outcome(0.5), 'WFD', 0);
    expect(it0.status).toBe('diagnosed');
  });
  it('repeating the original item never proves improvement', () => {
    let r = itemsFromOutcome(outcome(0.5), 'WFD', 0)[0];
    for (let i = 0; i < 5; i++) r = applyAttempt(r, { attemptId: `x${i}`, questionId: 'wfd-001', type: 'WFD', score: 1, at: i });
    expect(r.status).toBe('practicing');
    expect(r.repeats).toHaveLength(5);
    expect(r.independentRetests).toHaveLength(0);
  });
  it('one good unseen retest is not enough; two are', () => {
    let r = itemsFromOutcome(outcome(0.5), 'WFD', 0)[0];
    r = applyAttempt(r, { attemptId: 'b1', questionId: 'wfd-002', type: 'WFD', score: 1, at: 1 });
    expect(r.status).toBe('retested');
    r = applyAttempt(r, { attemptId: 'b2', questionId: 'wfd-003', type: 'WFD', score: 0.9, at: 2 });
    expect(r.status).toBe('improved');
    expect(reopen(r, 3).status).toBe('diagnosed');
  });
  it('the same attempt applied twice counts once', () => {
    let r = itemsFromOutcome(outcome(0.5), 'WFD', 0)[0];
    r = applyAttempt(r, { attemptId: 'b1', questionId: 'wfd-002', type: 'WFD', score: 1, at: 1 });
    r = applyAttempt(r, { attemptId: 'b1', questionId: 'wfd-002', type: 'WFD', score: 1, at: 1 });
    expect(r.independentRetests).toHaveLength(1);
  });
});

const ev = (attemptId: string, questionId: string, value: number, reasons: SkillEvidence['reasons']['retest'] = [], rev = 1): SkillEvidence => ({
  id: `${attemptId}:wfd.word_accuracy`, attemptId, outcomeId: `o-${attemptId}`, outcomeRevision: rev, sessionId: 'S', questionId, familyId: `fam-${questionId}`, band: 'wfd-short',
  itemType: 'WFD', skillId: 'listening.recall', metricId: 'wfd.word_accuracy', metricVersion: 'v', value, unit: 'ratio',
  applicability: { diagnosis: true, baseline: reasons.length === 0, retest: reasons.length === 0 }, reasons: { diagnosis: [], baseline: reasons, retest: reasons },
  labels: [], mode: 'strict', confidence: 'high', policyVersion: 'p', observedAt: 0,
});
const fact = (rid: string | undefined, attemptId: string, questionId: string, e: SkillEvidence[], at = 1): RetestFact => ({ sessionId: 'S', targetReviewId: rid, attemptId, questionId, familyId: `fam-${questionId}`, itemType: 'WFD', at, evidence: e, attemptReasons: [] });

describe('H1 targeted independent retest projection', () => {
  const base = () => itemsFromOutcome(outcome(0.5), 'WFD', 0, 'fam-wfd-001')[0];
  it('only sessions targeting this review count; same-type attempts elsewhere do not', () => {
    const r = base();
    const other = itemsFromOutcome(outcome(0.5), 'WFD', 0, 'fam-wfd-001')[0];
    const facts = [fact(r.id, 'b1', 'wfd-002', [ev('b1', 'wfd-002', 1)]), fact(other.id, 'b2', 'wfd-003', [ev('b2', 'wfd-003', 1)]), fact(undefined, 'b3', 'wfd-004', [ev('b3', 'wfd-004', 1)])];
    const p = projectReview(r, facts);
    expect(p.independentRetests.map((x) => x.attemptId)).toEqual(['b1']);
  });
  it('ineligible attempts are recorded as rejected with reasons, not counted', () => {
    const r = base();
    const p = projectReview(r, [fact(r.id, 'b1', 'wfd-002', [ev('b1', 'wfd-002', 1, ['ASSISTED'])]), fact(r.id, 'b2', 'wfd-001', [ev('b2', 'wfd-001', 1)])]);
    expect(p.independentRetests).toHaveLength(0);
    expect(p.rejectedRetests!.map((x) => x.reasons)).toEqual([['ASSISTED'], ['DUPLICATE_FAMILY']]);
  });
  it('rescore that removes eligibility recomputes the status; replay is idempotent', () => {
    const r = base();
    const good = [fact(r.id, 'b1', 'wfd-002', [ev('b1', 'wfd-002', 1)], 1), fact(r.id, 'b2', 'wfd-003', [ev('b2', 'wfd-003', 0.9)], 2)];
    const p1 = projectReview(r, good);
    expect(p1.status).toBe('improved');
    expect(projectReview(p1, good)).toBe(p1);
    const p2 = projectReview(p1, [good[0], fact(r.id, 'b2', 'wfd-003', [ev('b2', 'wfd-003', 0.9, ['SELF_CHECK'], 2)], 2)]);
    expect(p2.status).toBe('retested');
    expect(p2.independentRetests).toHaveLength(1);
  });
});
