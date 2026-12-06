import { describe, expect, it } from 'vitest';
import { computeSkillStates, MIN_SAMPLES } from './model';
import type { SkillEvidence } from '../evidence/policy';

const ev = (i: number, over: Partial<SkillEvidence> = {}): SkillEvidence => ({
  id: `o${i}:rs.ordered_match`, attemptId: `a${i}`, outcomeId: `o${i}`, outcomeRevision: 1, sessionId: 's', questionId: `rs-${i}`,
  familyId: null, band: 'rs-12-16', itemType: 'RS', skillId: 'speaking.content', metricId: 'rs.ordered_match', metricVersion: 'v1',
  value: 0.5 + i / 20, unit: 'ratio', applicability: { diagnosis: true, baseline: true, retest: true }, reasons: { diagnosis: [], baseline: [], retest: [] },
  labels: [], mode: 'strict', confidence: 'high', policyVersion: 'p', observedAt: i, ...over,
});
const content = (xs: SkillEvidence[]) => computeSkillStates(xs).find((s) => s.skill === 'speaking.content')!;

describe('computeSkillStates', () => {
  it('stays unknown below the minimum sample count', () => {
    const s = content(Array.from({ length: MIN_SAMPLES - 1 }, (_, i) => ev(i)));
    expect(s.confidence).toBe('unknown');
    expect(s.estimate).toBeNull();
  });
  it('separates comparable strict samples from training evidence', () => {
    const s = content([ev(1), ev(2), ev(3, { mode: 'practice', applicability: { diagnosis: true, baseline: false, retest: false }, labels: ['辅助：slow'] })]);
    expect(s.evidenceCount).toBe(3);
    expect(s.comparableCount).toBe(2);
    expect(s.assistedShare).toBeCloseTo(1 / 3);
  });
  it('context labels such as synthetic or familiarity do not count as assistance', () => {
    const s = content([ev(1, { labels: ['合成验收数据'] }), ev(2, { labels: ['熟悉：原题'] }), ev(3)]);
    expect(s.assistedShare).toBe(0);
  });
  it('ignores evidence not eligible for diagnosis', () => {
    const s = content([ev(1), ev(2), ev(3, { applicability: { diagnosis: false, baseline: false, retest: false } })]);
    expect(s.evidenceCount).toBe(2);
  });
});
