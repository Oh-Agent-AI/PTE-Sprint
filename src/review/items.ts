/**
 * Mistake lifecycle (PRD §8): new → diagnosed → practicing → due → retested → improved / unresolved.
 * One correct retest does not mark a skill mastered: `improved` needs
 * IMPROVE_THRESHOLD independent (unseen) successes.
 */
import type { ErrorPattern, VerifiedOutcome } from '../assessment/types';
import { newId } from '../exam-core/ids';
import type { ItemType, SkillId } from '../exams/pte-academic/spec';

export type ReviewStatus = 'new' | 'diagnosed' | 'practicing' | 'due' | 'retested' | 'improved' | 'unresolved';

export const GOOD_SCORE = 0.8;
export const IMPROVE_THRESHOLD = 2;
const DAY = 86_400_000;
const INTERVALS = [1, 3, 7, 14];

export interface ReviewItem {
  id: string;
  questionId: string;
  type: ItemType;
  skill: SkillId;
  errorCodes: ErrorPattern['code'][];
  sourceAttemptId: string;
  sourceOutcomeId: string;
  status: ReviewStatus;
  createdAt: number;
  dueAt: number;
  step: number;
  /** Results of retests on *different* items of the same type/skill. */
  independentRetests: { attemptId: string; questionId: string; score: number; at: number }[];
  /** Repeats of the original item: memory consolidation, not evidence of transfer. */
  repeats: { attemptId: string; score: number; at: number }[];
  starred: boolean;
  /** Learner's correction of the diagnosis. */
  learnerNote?: string;
  diagnosisRejected?: boolean;
}

export function itemsFromOutcome(outcome: VerifiedOutcome, type: ItemType, now: number): ReviewItem[] {
  if (outcome.practice_score == null || outcome.practice_score >= GOOD_SCORE) return [];
  const actionable = outcome.errors.filter((e) => e.code !== 'transcript_unavailable');
  if (actionable.length === 0) return [];
  const primary = actionable[0];
  return [{
    id: newId('rev'),
    questionId: outcome.question_id.split('@')[0],
    type,
    skill: primary.skill,
    errorCodes: actionable.map((e) => e.code),
    sourceAttemptId: outcome.attempt_id,
    sourceOutcomeId: outcome.id,
    status: 'diagnosed',
    createdAt: now,
    dueAt: now + INTERVALS[0] * DAY,
    step: 0,
    independentRetests: [],
    repeats: [],
    starred: false,
  }];
}

/** Apply a new scored attempt to an existing review item. */
export function applyAttempt(item: ReviewItem, a: { attemptId: string; questionId: string; type: ItemType; score: number | null; at: number }): ReviewItem {
  if (a.score == null || a.type !== item.type) return item;
  const next = structuredClone(item);
  if (a.questionId === item.questionId) {
    next.repeats.push({ attemptId: a.attemptId, score: a.score, at: a.at });
    if (next.status === 'diagnosed' || next.status === 'new' || next.status === 'due') next.status = 'practicing';
    next.dueAt = a.at + INTERVALS[Math.min(next.step, INTERVALS.length - 1)] * DAY;
    return next;
  }
  next.independentRetests.push({ attemptId: a.attemptId, questionId: a.questionId, score: a.score, at: a.at });
  const goods = next.independentRetests.filter((r) => r.score >= GOOD_SCORE).length;
  const recent = next.independentRetests.slice(-2);
  if (goods >= IMPROVE_THRESHOLD && recent.every((r) => r.score >= GOOD_SCORE)) {
    next.status = 'improved';
  } else if (a.score < GOOD_SCORE && next.independentRetests.length >= 3) {
    next.status = 'unresolved';
  } else {
    next.status = 'retested';
  }
  next.step = a.score >= GOOD_SCORE ? next.step + 1 : 0;
  next.dueAt = a.at + INTERVALS[Math.min(next.step, INTERVALS.length - 1)] * DAY;
  return next;
}

/** Re-open an item when the same error shows up again. */
export function reopen(item: ReviewItem, now: number): ReviewItem {
  if (item.status !== 'improved') return item;
  return { ...item, status: 'diagnosed', step: 0, dueAt: now };
}

export function refreshDue(item: ReviewItem, now: number): ReviewItem {
  if ((item.status === 'practicing' || item.status === 'retested' || item.status === 'diagnosed') && item.dueAt <= now) {
    return { ...item, status: 'due' };
  }
  return item;
}

export const STATUS_LABEL: Record<ReviewStatus, string> = {
  new: '新错题', diagnosed: '已诊断', practicing: '练习中', due: '待复习', retested: '已复测', improved: '已改善', unresolved: '未解决',
};
