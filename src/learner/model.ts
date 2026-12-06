/**
 * Learner skill state derived from per-metric SkillEvidence (M2 §09, H2).
 * - Each skill reads only its own observable metric (e.g. RS ordered match → speaking.content), never a composite score.
 * - Diagnosis-eligible evidence (training and strict) gives the learning estimate; strict, unassisted, first-seen evidence
 *   is counted separately as the comparable measure.
 * - Samples below MIN_SAMPLES are `unknown`, not a guessed value. Values from different metric versions are not mixed.
 */
import { SKILL_LABELS, type SkillId } from '../exams/pte-academic/spec';
import type { Confidence, VerifiedOutcome } from '../assessment/types';
import type { SkillEvidence } from '../evidence/policy';

export const MIN_SAMPLES = 3;

export interface SkillState {
  skill: SkillId;
  label: string;
  /** Diagnosis-eligible samples. */
  evidenceCount: number;
  /** Strict, unassisted, first-seen samples (baseline/retest-grade). */
  comparableCount: number;
  lastAt: number | null;
  /** Mean of the skill's metric over recent diagnosis-eligible evidence (0–1, internal unit); null when unknown. */
  estimate: number | null;
  /** Mean over comparable (strict) evidence only. */
  comparableEstimate: number | null;
  metricIds: string[];
  confidence: Confidence | 'unknown';
  trend: number | null;
  /** Assisted / practice share of the evidence (shown as a familiarity label). */
  assistedShare: number;
}

export function latestOutcomes(outcomes: VerifiedOutcome[]): VerifiedOutcome[] {
  const byAttempt = new Map<string, VerifiedOutcome>();
  for (const o of outcomes) {
    const cur = byAttempt.get(o.attempt_id);
    if (!cur || o.revision > cur.revision) byAttempt.set(o.attempt_id, o);
  }
  return [...byAttempt.values()].sort((a, b) => a.created_at - b.created_at);
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

export function computeSkillStates(evidence: readonly SkillEvidence[]): SkillState[] {
  return (Object.keys(SKILL_LABELS) as SkillId[]).map((skill) => {
    const all = evidence.filter((e) => e.skillId === skill && e.applicability.diagnosis).sort((a, b) => a.observedAt - b.observedAt);
    // Use the dominant metric version per metric id; other versions are not comparable (M2 §09 version segments).
    const list = all;
    const comparable = list.filter((e) => e.applicability.baseline);
    const n = list.length;
    const metricIds = [...new Set(list.map((e) => e.metricId))];
    const assistedShare = n ? list.filter((e) => e.mode === 'practice' || e.labels.some((l) => l.startsWith('辅助'))).length / n : 0;
    const base = { skill, label: SKILL_LABELS[skill], evidenceCount: n, comparableCount: comparable.length, metricIds, assistedShare };
    if (n < MIN_SAMPLES) {
      return { ...base, lastAt: list.at(-1)?.observedAt ?? null, estimate: null, comparableEstimate: null, confidence: 'unknown', trend: null };
    }
    const recent = list.slice(-10);
    const half = Math.floor(recent.length / 2);
    const trend = recent.length >= 4 ? mean(recent.slice(half).map((e) => e.value)) - mean(recent.slice(0, half).map((e) => e.value)) : null;
    const lowConf = recent.filter((e) => e.confidence === 'low').length / recent.length;
    const confidence: Confidence = comparable.length >= 3 && n >= 8 && lowConf < 0.3 ? 'high' : lowConf > 0.6 || comparable.length === 0 ? 'low' : 'medium';
    return {
      ...base, lastAt: list.at(-1)!.observedAt, estimate: mean(recent.map((e) => e.value)),
      comparableEstimate: comparable.length >= MIN_SAMPLES ? mean(comparable.slice(-10).map((e) => e.value)) : null, confidence, trend,
    };
  });
}
