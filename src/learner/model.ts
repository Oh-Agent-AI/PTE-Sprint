/**
 * Learner skill state derived purely from VerifiedOutcomes (PRD §8 能力档案).
 * Samples below MIN_SAMPLES are reported as `unknown` rather than a guessed value.
 */
import { SKILL_LABELS, type SkillId } from '../exams/pte-academic/spec';
import type { Confidence, VerifiedOutcome } from '../assessment/types';
import { getQuestion } from '../exams/pte-academic/bank';

export const MIN_SAMPLES = 3;

export interface SkillState {
  skill: SkillId;
  label: string;
  evidenceCount: number;
  lastAt: number | null;
  /** Mean practice score 0–1 over recent evidence; null when unknown. */
  estimate: number | null;
  confidence: Confidence | 'unknown';
  /** Difference between the latest half and earlier half of evidence; null if insufficient. */
  trend: number | null;
}

export function latestOutcomes(outcomes: VerifiedOutcome[]): VerifiedOutcome[] {
  const byAttempt = new Map<string, VerifiedOutcome>();
  for (const o of outcomes) {
    const cur = byAttempt.get(o.attempt_id);
    if (!cur || o.revision > cur.revision) byAttempt.set(o.attempt_id, o);
  }
  return [...byAttempt.values()].sort((a, b) => a.created_at - b.created_at);
}

export function computeSkillStates(outcomes: VerifiedOutcome[]): SkillState[] {
  const latest = latestOutcomes(outcomes).filter((o) => o.practice_score != null);
  const bySkill = new Map<SkillId, VerifiedOutcome[]>();
  for (const o of latest) {
    const qid = o.question_id.split('@')[0];
    let skills: SkillId[] = [];
    try { skills = getQuestion(qid).skills; } catch { continue; }
    for (const s of skills) {
      if (!bySkill.has(s)) bySkill.set(s, []);
      bySkill.get(s)!.push(o);
    }
  }
  return (Object.keys(SKILL_LABELS) as SkillId[]).map((skill) => {
    const list = bySkill.get(skill) ?? [];
    const recent = list.slice(-10);
    const n = list.length;
    if (n < MIN_SAMPLES) {
      return { skill, label: SKILL_LABELS[skill], evidenceCount: n, lastAt: list.at(-1)?.created_at ?? null, estimate: null, confidence: 'unknown', trend: null };
    }
    const mean = (xs: VerifiedOutcome[]) => xs.reduce((a, o) => a + (o.practice_score ?? 0), 0) / xs.length;
    const half = Math.floor(recent.length / 2);
    const trend = recent.length >= 4 ? mean(recent.slice(half)) - mean(recent.slice(0, half)) : null;
    const lowConf = recent.filter((o) => o.confidence === 'low').length / recent.length;
    const confidence: Confidence = n >= 8 && lowConf < 0.3 ? 'high' : lowConf > 0.6 ? 'low' : 'medium';
    return { skill, label: SKILL_LABELS[skill], evidenceCount: n, lastAt: list.at(-1)!.created_at, estimate: mean(recent), confidence, trend };
  });
}
