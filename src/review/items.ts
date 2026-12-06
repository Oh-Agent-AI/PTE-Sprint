/**
 * Mistake lifecycle (PRD §8): new → diagnosed → practicing → due → retested → improved / unresolved.
 *
 * H1 hardening: a review item's retest history is a *projection*, recomputed from scored evidence:
 *  - Independent retests count only from strict sessions that explicitly target this review (`assessment.targetReviewId`),
 *    on retest-eligible evidence (first-seen, unassisted, valid metric — Evidence Policy), once per attempt and per family.
 *  - Repeats of the original item (or its family) are consolidation, never proof of transfer.
 *  - An attempt is never spread across several unrelated reviews of the same item type.
 *  - Rescoring replaces the attempt's value (latest revision); losing eligibility removes it and the status is recomputed.
 */
import type { ErrorPattern, VerifiedOutcome } from '../assessment/types';
import { newId } from '../exam-core/ids';
import type { ItemType, SkillId } from '../exams/pte-academic/spec';
import type { ReasonCode, SkillEvidence } from '../evidence/policy';

export type ReviewStatus = 'new' | 'diagnosed' | 'practicing' | 'due' | 'retested' | 'improved' | 'unresolved';

export const GOOD_SCORE = 0.8;
export const IMPROVE_THRESHOLD = 2;
const DAY = 86_400_000;
const INTERVALS = [1, 3, 7, 14];

export interface ReviewItem {
  id: string;
  questionId: string;
  familyId?: string;
  type: ItemType;
  skill: SkillId;
  /** Metric the review is judged on (e.g. rs.ordered_match). */
  metricId?: string;
  errorCodes: ErrorPattern['code'][];
  sourceAttemptId: string;
  sourceOutcomeId: string;
  status: ReviewStatus;
  createdAt: number;
  dueAt: number;
  step: number;
  /** Results of eligible retests on *different*, first-seen items of the same skill, in a session targeting this review. */
  independentRetests: { attemptId: string; questionId: string; score: number; at: number; outcomeRevision?: number }[];
  /** Repeats of the original item: memory consolidation, not evidence of transfer. */
  repeats: { attemptId: string; score: number; at: number }[];
  /** Attempts that targeted this review but were not counted, with the reason (shown in Review). */
  rejectedRetests?: { attemptId: string; questionId: string; reasons: ReasonCode[]; at: number }[];
  starred: boolean;
  /** Learner's correction of the diagnosis. */
  learnerNote?: string;
  diagnosisRejected?: boolean;
  /** Last revision of the projection (bumped when recomputed with changes). */
  projectionRevision?: number;
}

const PRIMARY_METRIC: Record<ItemType, string> = { RS: 'rs.ordered_match', RA: 'ra.content_ratio', WFD: 'wfd.word_accuracy' };

export function itemsFromOutcome(outcome: VerifiedOutcome, type: ItemType, now: number, familyId?: string): ReviewItem[] {
  if (outcome.practice_score == null || outcome.practice_score >= GOOD_SCORE) return [];
  const actionable = outcome.errors.filter((e) => e.code !== 'transcript_unavailable');
  if (actionable.length === 0) return [];
  const primary = actionable[0];
  return [{
    id: newId('rev'),
    questionId: outcome.question_id.split('@')[0],
    familyId,
    type,
    skill: primary.skill,
    metricId: PRIMARY_METRIC[type],
    errorCodes: actionable.map((e) => e.code),
    sourceAttemptId: outcome.attempt_id,
    sourceOutcomeId: outcome.id,
    status: 'diagnosed',
    createdAt: now,
    dueAt: now + INTERVALS[0] * DAY,
    step: 0,
    independentRetests: [],
    repeats: [],
    rejectedRetests: [],
    starred: false,
  }];
}

/** Apply a new scored attempt to an existing review item (pure; used by the projection). */
export function applyAttempt(item: ReviewItem, a: { attemptId: string; questionId: string; familyId?: string; type: ItemType; score: number | null; at: number; outcomeRevision?: number }): ReviewItem {
  if (a.score == null || a.type !== item.type) return item;
  const next = structuredClone(item);
  const sameItem = a.questionId === item.questionId || (!!a.familyId && a.familyId === item.familyId);
  if (sameItem) {
    if (next.repeats.some((r) => r.attemptId === a.attemptId)) return item;
    next.repeats.push({ attemptId: a.attemptId, score: a.score, at: a.at });
    if (next.status === 'diagnosed' || next.status === 'new' || next.status === 'due') next.status = 'practicing';
    next.dueAt = a.at + INTERVALS[Math.min(next.step, INTERVALS.length - 1)] * DAY;
    return next;
  }
  // Idempotent per attempt: a re-delivered or rescored attempt replaces its earlier value instead of adding a sample.
  const existing = next.independentRetests.findIndex((r) => r.attemptId === a.attemptId);
  if (existing >= 0) next.independentRetests[existing] = { attemptId: a.attemptId, questionId: a.questionId, score: a.score, at: a.at, outcomeRevision: a.outcomeRevision };
  else next.independentRetests.push({ attemptId: a.attemptId, questionId: a.questionId, score: a.score, at: a.at, outcomeRevision: a.outcomeRevision });
  return withRetestStatus(next, a.at);
}

function withRetestStatus(next: ReviewItem, at: number): ReviewItem {
  const rs = next.independentRetests;
  if (rs.length === 0) return next;
  const last = rs.at(-1)!;
  const goods = rs.filter((r) => r.score >= GOOD_SCORE).length;
  const recent = rs.slice(-2);
  if (goods >= IMPROVE_THRESHOLD && recent.length >= 2 && recent.every((r) => r.score >= GOOD_SCORE)) next.status = 'improved';
  else if (last.score < GOOD_SCORE && rs.length >= 3) next.status = 'unresolved';
  else next.status = 'retested';
  next.step = last.score >= GOOD_SCORE ? Math.min(next.step + 1, INTERVALS.length - 1) : 0;
  next.dueAt = at + INTERVALS[Math.min(next.step, INTERVALS.length - 1)] * DAY;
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

export interface RetestFact {
  sessionId: string;
  targetReviewId?: string;
  attemptId: string;
  questionId: string;
  familyId: string | null;
  itemType: ItemType;
  at: number;
  /** Evidence rows for this attempt (all metrics), from the Evidence Policy. */
  evidence: SkillEvidence[];
  /** Attempt-level retest exclusion reasons (pending, failed, seen…). */
  attemptReasons: ReasonCode[];
}

/**
 * Recompute retest history of one review from the full set of facts (idempotent, replay-safe).
 * Only facts whose session targets this review are considered; each family counts once (first attempt).
 */
export function projectReview(item: ReviewItem, facts: readonly RetestFact[]): ReviewItem {
  const metricId = item.metricId ?? PRIMARY_METRIC[item.type];
  const targeted = facts.filter((f) => f.targetReviewId === item.id && f.attemptId !== item.sourceAttemptId).sort((a, b) => a.at - b.at);
  const counted: ReviewItem['independentRetests'] = [];
  const rejected: NonNullable<ReviewItem['rejectedRetests']> = [];
  const families = new Set<string>([item.familyId ?? `fam-${item.questionId}`]);
  for (const f of targeted) {
    const ev = f.evidence.find((e) => e.metricId === metricId);
    const reasons: ReasonCode[] = ev ? [...ev.reasons.retest] : f.attemptReasons.length ? [...f.attemptReasons] : ['PENDING'];
    if (f.itemType !== item.type) reasons.push('NOT_COMPARABLE');
    const fam = f.familyId ?? `fam-${f.questionId}`;
    if (families.has(fam) && !reasons.includes('SEEN_ITEM')) reasons.push('DUPLICATE_FAMILY');
    if (reasons.length || !ev) { rejected.push({ attemptId: f.attemptId, questionId: f.questionId, reasons: [...new Set(reasons)], at: f.at }); continue; }
    families.add(fam);
    counted.push({ attemptId: f.attemptId, questionId: f.questionId, score: ev.value, at: f.at, outcomeRevision: ev.outcomeRevision });
  }
  const before = JSON.stringify([item.independentRetests, item.rejectedRetests ?? []]);
  if (before === JSON.stringify([counted, rejected])) return item;
  let next: ReviewItem = { ...structuredClone(item), independentRetests: [], rejectedRetests: rejected, projectionRevision: (item.projectionRevision ?? 0) + 1 };
  if (counted.length === 0) {
    // Lost all counted retests (e.g. rescore removed eligibility): fall back to the practice state.
    next.status = next.repeats.length ? 'practicing' : 'diagnosed';
    next.step = 0;
    return next;
  }
  next.independentRetests = counted;
  next = withRetestStatus(next, counted.at(-1)!.at);
  return next;
}

export const STATUS_LABEL: Record<ReviewStatus, string> = {
  new: '新错题', diagnosed: '已诊断', practicing: '练习中', due: '待复习', retested: '已复测', improved: '已改善', unresolved: '未解决',
};
