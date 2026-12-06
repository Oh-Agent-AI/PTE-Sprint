import { describe, expect, it } from 'vitest';
import { assessFluency } from './fluency';

const audio = { durationMs: 3000, onsetMs: 120, voicedRatio: 0.95, longPauses: 0, peakLevel: 0.8, speechLevel: 0.1 };
// Real SpeechAnalyzer timings from scripts/bench.
const fluent = [['Please', 0, 0.3], ['submit', 0.3, 0.42], ['your', 0.72, 0.24], ['assignment', 0.96, 0.54], ['before', 1.5, 0.24], ['the', 1.74, 0.3], ['end', 2.04, 0.12], ['of', 2.16, 0.24], ['the', 2.4, 0.12], ['week.', 2.52, 0.52]] as const;
const hesitant = [['Please', 0, 0.3], ['submit', 0.3, 0.48], ['your.', 0.78, 0.66], ['Assignment', 1.44, 1.5], ['before.', 2.94, 0.96], ['The', 4.02, 0.54], ['end', 4.56, 0.18], ['of', 4.74, 0.18], ['the', 4.92, 0.12], ['week.', 5.04, 0.41]] as const;
const toW = (a: readonly (readonly [string, number, number])[]) => a.map(([w, t, d]) => ({ w, t, d }));

describe('assessFluency', () => {
  it('fluent native reading scores ~1', () => {
    const f = assessFluency(audio, toW(fluent));
    expect(f.index).toBe(1);
    expect(f.hesitations).toHaveLength(0);
    expect(f.rateWps!).toBeGreaterThan(3);
  });
  it('detects hesitations from stretched words, without double-counting acoustic pauses', () => {
    const f = assessFluency({ ...audio, longPauses: 2 }, toW(hesitant));
    expect(f.hesitations.map((h) => h.word)).toEqual(['Assignment', 'before']);
    expect(f.components.find((c) => c.key === 'pauses')!.why).toContain('2 处');
    expect(f.index).toBeLessThan(0.85);
  });
  it('without timings falls back to acoustic pauses + onset', () => {
    const f = assessFluency({ ...audio, onsetMs: 3500, longPauses: 1 });
    expect(f.rateWps).toBeNull();
    expect(f.index).toBeCloseTo(1 - 0.3 - 0.12, 5);
  });
});
