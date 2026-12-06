import { describe, expect, it } from 'vitest';
import type { VerifiedOutcome } from '../assessment/types';
import { applyAttempt, itemsFromOutcome, reopen } from './items';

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
  it('repeated failures on unseen items become unresolved', () => {
    let r = itemsFromOutcome(outcome(0.5), 'WFD', 0)[0];
    for (let i = 0; i < 3; i++) r = applyAttempt(r, { attemptId: `c${i}`, questionId: `wfd-00${i + 2}`, type: 'WFD', score: 0.4, at: i });
    expect(r.status).toBe('unresolved');
  });
});
