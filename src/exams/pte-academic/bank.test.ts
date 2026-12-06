import { describe, expect, it } from 'vitest';
import { QUESTION_BANK, emptyExposure, exposureFromQuestions, getQuestion, pickQuestions, poolInventory, seenReason, validateBank, type QuestionVersion } from './bank';
import { textFingerprint } from '../../content/hash';

describe('H6 versioned bank and isolated pools', () => {
  it('bank passes content checks (hashes, originality, cross-pool isolation)', () => {
    expect(validateBank()).toEqual([]);
  });
  it('the RS assessment pool can serve a baseline + two retest groups of 3 in the 12–16 word band', () => {
    const inv = poolInventory(emptyExposure()).find((r) => r.type === 'RS' && r.band === 'rs-12-16')!;
    expect(inv.unseen).toBeGreaterThanOrEqual(9);
  });
  it('strict picks never come from the learning pool and vice versa', () => {
    const a = pickQuestions('RS', 50, emptyExposure(), { pool: 'assessment' }).items;
    const l = pickQuestions('RS', 50, emptyExposure(), { pool: 'learning' }).items;
    expect(a.every((q) => q.pool === 'assessment')).toBe(true);
    expect(l.every((q) => q.pool === 'learning')).toBe(true);
  });
  it('fingerprint ignores case/punctuation; near-duplicates and families count as seen', () => {
    expect(textFingerprint('The lecture, has been moved!')).toBe(textFingerprint('the lecture has been MOVED'));
    const seen = exposureFromQuestions([getQuestion('lrs-001')]);
    expect(seenReason(getQuestion('lrs-002'), seen)).toBe('DUPLICATE_FAMILY'); // same family
    const renamed: QuestionVersion = { ...getQuestion('rs-013'), id: 'rs-999', familyId: 'fam-new', textHash: 'x' };
    const ex = exposureFromQuestions([getQuestion('rs-013')]);
    expect(seenReason(renamed, ex)).toBe('DUPLICATE_FAMILY'); // re-numbered copy of an exposed item
    expect(seenReason(getQuestion('rs-014'), ex)).toBeNull();
  });
  it('requireUnseen returns no exposed item and at most one per family; exhaustion yields a shortfall', () => {
    const allRs = QUESTION_BANK.filter((q) => q.type === 'RS' && q.pool === 'assessment');
    const ex = exposureFromQuestions(allRs.slice(0, allRs.length - 1));
    const r = pickQuestions('RS', 3, ex, { pool: 'assessment', requireUnseen: true });
    expect(r.items).toHaveLength(1);
    const lf = pickQuestions('RS', 10, emptyExposure(), { pool: 'learning', requireUnseen: true }).items;
    expect(new Set(lf.map((q) => q.familyId)).size).toBe(lf.length);
  });
  it('validateBank catches a learning item that copies an assessment item', () => {
    const bad = [...QUESTION_BANK, { ...getQuestion('rs-013'), id: 'lrs-x', pool: 'learning' as const, familyId: 'fam-lrs-x' }];
    expect(validateBank(bad).some((p) => p.includes('across pools'))).toBe(true);
  });
});
