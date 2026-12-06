import { describe, expect, it } from 'vitest';
import { computeSprintOutcome, createPlan, median } from './assessment';
import { DEFAULT_TRIAL } from '../config/trial';
import type { SkillEvidence } from '../evidence/policy';

const plan = createPlan({ sprintId: 'sp', protocol: DEFAULT_TRIAL.rs, trialVersion: DEFAULT_TRIAL.version, now: 0 });
let n = 0;
const ev = (role: 'baseline' | 'retest', value: number, over: Partial<SkillEvidence> = {}): SkillEvidence => {
  n++;
  return {
    id: `o${n}:rs.ordered_match`, attemptId: `a${n}`, outcomeId: `o${n}`, outcomeRevision: 1, sessionId: `S-${role}`, questionId: `rs-${n}`, familyId: `fam-${n}`, band: 'rs-12-16',
    itemType: 'RS', skillId: 'speaking.content', metricId: 'rs.ordered_match', metricVersion: 'ordered-lcs-v1', value, unit: 'ratio',
    applicability: { diagnosis: true, baseline: true, retest: true }, reasons: { diagnosis: [], baseline: [], retest: [] }, labels: [], mode: 'strict', confidence: 'high',
    policyVersion: 'p', observedAt: n, assessment: { planId: plan.id, role }, ...over,
  };
};

describe('H5 RS sprint outcome (M2 §09 demo values)', () => {
  it('baseline 55/62/66 → retest 76/83/86 is "met and improved" (+21 points)', () => {
    const evidence = [ev('baseline', 0.55), ev('baseline', 0.62), ev('baseline', 0.66), ev('retest', 0.76), ev('retest', 0.83), ev('retest', 0.86)];
    const o = computeSprintOutcome(plan, { evidence, unusable: [] }, null, 1);
    expect(o.baseline.median).toBe(0.62);
    expect(o.retest.median).toBe(0.83);
    expect(o.delta).toBe(0.21);
    expect(o.improvementStatus).toBe('met_and_improved');
    // Idempotent: same inputs → same revision.
    expect(computeSprintOutcome(plan, { evidence, unusable: [] }, o, 2)).toEqual(o);
  });
  it('fewer than 3 valid retest samples → insufficient, with missing count', () => {
    const evidence = [ev('baseline', 0.5), ev('baseline', 0.5), ev('baseline', 0.5), ev('retest', 0.9), ev('retest', 0.9, { reasons: { diagnosis: [], baseline: ['ASSISTED'], retest: ['ASSISTED'] } })];
    const o = computeSprintOutcome(plan, { evidence, unusable: [{ attemptId: 'x', questionId: 'rs-x', reasons: ['PENDING'], role: 'retest', planId: plan.id }] }, null, 1);
    expect(o.improvementStatus).toBe('insufficient_evidence');
    expect(o.reasonCodes).toContain('RETEST_MISSING:2');
    expect(o.retest.excluded.map((x) => x.reasons[0])).toEqual(['ASSISTED', 'PENDING']);
  });
  it('wrong band and duplicated family are excluded; one attempt counts once', () => {
    const a = ev('retest', 0.9);
    const evidence = [ev('baseline', 0.5), ev('baseline', 0.5), ev('baseline', 0.5), a, a, ev('retest', 0.9, { band: 'rs-short' }), ev('retest', 0.9, { familyId: a.familyId })];
    const o = computeSprintOutcome(plan, { evidence, unusable: [] }, null, 1);
    expect(o.retest.valid).toBe(1);
    expect(o.retest.excluded.flatMap((x) => x.reasons)).toEqual(['NOT_COMPARABLE', 'DUPLICATE_FAMILY']);
  });
  it('improved but not met / met but not improved / not met', () => {
    const mk = (b: number[], r: number[]) => computeSprintOutcome(plan, { evidence: [...b.map((v) => ev('baseline', v)), ...r.map((v) => ev('retest', v))], unusable: [] }, null, 1).improvementStatus;
    expect(mk([0.4, 0.45, 0.5], [0.6, 0.62, 0.7])).toBe('improved_not_met');
    expect(mk([0.8, 0.82, 0.85], [0.82, 0.84, 0.86])).toBe('met_not_improved');
    expect(mk([0.5, 0.5, 0.5], [0.52, 0.55, 0.5])).toBe('not_met');
  });
  it('a rescore that changes the verdict creates a new revision flagged as changed', () => {
    const b = [ev('baseline', 0.55), ev('baseline', 0.62), ev('baseline', 0.66)];
    const r = [ev('retest', 0.76), ev('retest', 0.83), ev('retest', 0.86)];
    const o1 = computeSprintOutcome(plan, { evidence: [...b, ...r], unusable: [] }, null, 1);
    const r2 = [r[0], { ...r[1], outcomeRevision: 2, value: 0.7 }, r[2]];
    const o2 = computeSprintOutcome(plan, { evidence: [...b, ...r2], unusable: [] }, o1, 2);
    expect(o2.revision).toBe(2);
    expect(o2.improvementStatus).toBe('improved_not_met');
    expect(o2.changedConclusion).toBe(true);
  });
  it('median', () => { expect(median([3, 1, 2])).toBe(2); expect(median([])).toBeNull(); });
});
