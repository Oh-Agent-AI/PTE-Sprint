/**
 * AssessmentPlan and SprintOutcome (M2 §09/§10, H5). Pure.
 *
 * A plan binds a target (skill, optionally a review item) to one metric and a frozen protocol. Baseline and retest
 * groups are projected from Evidence Policy rows of sessions tagged with the plan id; the stage conclusion is only
 * ever derived here, never from task completion. Counting is idempotent by planId + attemptId, families are deduped,
 * and a rescore that changes eligibility produces a new outcome revision marked as changed.
 */
import { newId } from '../exam-core/ids';
import type { ReasonCode, SkillEvidence } from '../evidence/policy';
import type { RsProtocolConfig } from '../config/trial';
import { fnv1a, stableStringify } from '../content/hash';
import { EVIDENCE_POLICY_VERSION } from '../evidence/policy';

export interface AssessmentPlan {
  id: string;
  sprintId: string | null;
  targetSkillId: 'speaking.content';
  targetReviewId?: string;
  metricId: string;
  metricVersion: string;
  protocol: RsProtocolConfig;
  eligibilityPolicyVersion: string;
  trialVersion: string;
  /** Explicit baseline refs when reusing earlier strict evidence (evidence ids). Frozen at creation. */
  baselineRefs: string[];
  status: 'draft' | 'active' | 'closed';
  createdAt: number;
  frozenAt: number | null;
}

export type ImprovementStatus =
  | 'insufficient_evidence'   // 证据不足 / 不可评估
  | 'met_and_improved'        // 达标且改善
  | 'improved_not_met'        // 观察到改善，未达标
  | 'met_not_improved'        // 达标但可比改善不足
  | 'not_met';                // 未达标

export const IMPROVEMENT_ZH: Record<ImprovementStatus, string> = {
  insufficient_evidence: '证据不足', met_and_improved: '达标且改善', improved_not_met: '本轮观察到改善（未达标）',
  met_not_improved: '达标，但可比改善不足', not_met: '未达标',
};

export interface GroupResult {
  refs: { attemptId: string; evidenceId: string; questionId: string; familyId: string | null; value: number; outcomeRevision: number }[];
  median: number | null;
  valid: number;
  required: number;
  excluded: { attemptId: string; questionId: string; reasons: ReasonCode[] }[];
  atThreshold: number;
}

export interface SprintOutcome {
  id: string;
  planId: string;
  revision: number;
  baseline: GroupResult;
  retest: GroupResult;
  delta: number | null;
  meetingTarget: boolean | null;
  improvementStatus: ImprovementStatus;
  reasonCodes: string[];
  /** True when this revision changed the conclusion of the previous one (e.g. after a rescore). */
  changedConclusion: boolean;
  /** Hash of the inputs, so recomputation with identical inputs is a no-op. */
  inputHash: string;
  computedAt: number;
}

export function createPlan(input: { sprintId: string | null; protocol: RsProtocolConfig; trialVersion: string; targetReviewId?: string; baselineRefs?: string[]; now: number }): AssessmentPlan {
  return {
    id: newId('apl'), sprintId: input.sprintId, targetSkillId: 'speaking.content', targetReviewId: input.targetReviewId,
    metricId: input.protocol.metricId, metricVersion: 'ordered-lcs-v1', protocol: { ...input.protocol },
    eligibilityPolicyVersion: EVIDENCE_POLICY_VERSION, trialVersion: input.trialVersion, baselineRefs: input.baselineRefs ?? [],
    status: 'active', createdAt: input.now, frozenAt: input.now,
  };
}

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Evidence rows usable for a plan group; plus the rejected attempts with reasons. */
function group(plan: AssessmentPlan, rows: readonly SkillEvidence[], role: 'baseline' | 'retest', use: 'baseline' | 'retest', pendingAttempts: { attemptId: string; questionId: string; reasons: ReasonCode[]; role: string; planId?: string }[]): GroupResult {
  const p = plan.protocol;
  const required = p.groupSize;
  const tagged = rows.filter((e) => e.metricId === plan.metricId && (
    role === 'baseline'
      ? (plan.baselineRefs.includes(e.id) || (e.assessment?.planId === plan.id && e.assessment.role === 'baseline'))
      : (e.assessment?.planId === plan.id && (e.assessment.role === 'retest' || e.assessment.role === 'supplement'))
  )).sort((a, b) => a.observedAt - b.observedAt);
  const refs: GroupResult['refs'] = [];
  const excluded: GroupResult['excluded'] = [];
  const families = new Set<string>();
  const seenAttempts = new Set<string>();
  for (const e of tagged) {
    if (seenAttempts.has(e.attemptId)) continue;
    seenAttempts.add(e.attemptId);
    const reasons: ReasonCode[] = [...e.reasons[use]];
    if (e.band !== p.band) reasons.push('NOT_COMPARABLE');
    const fam = e.familyId ?? e.questionId;
    if (families.has(fam)) reasons.push('DUPLICATE_FAMILY');
    if (reasons.length) { excluded.push({ attemptId: e.attemptId, questionId: e.questionId, reasons: [...new Set(reasons)] }); continue; }
    // Frozen cap: groupSize + supplementLimit attempts at most are ever considered (no re-rolling for a high value).
    if (refs.length >= required) continue;
    families.add(fam);
    refs.push({ attemptId: e.attemptId, evidenceId: e.id, questionId: e.questionId, familyId: e.familyId, value: e.value, outcomeRevision: e.outcomeRevision });
  }
  for (const a of pendingAttempts) {
    if (a.planId !== plan.id || seenAttempts.has(a.attemptId)) continue;
    if (role === 'baseline' ? a.role !== 'baseline' : a.role === 'baseline') continue;
    excluded.push({ attemptId: a.attemptId, questionId: a.questionId, reasons: a.reasons });
  }
  const vals = refs.map((r) => r.value);
  return { refs, median: refs.length >= required ? median(vals) : null, valid: refs.length, required, excluded, atThreshold: vals.filter((v) => v >= p.itemThreshold).length };
}

export interface OutcomeInputs {
  evidence: readonly SkillEvidence[];
  /** Attempts in plan sessions without a usable metric (pending, failed, invalid) — reported as missing with reasons. */
  unusable: { attemptId: string; questionId: string; reasons: ReasonCode[]; role: string; planId?: string }[];
}

export function computeSprintOutcome(plan: AssessmentPlan, inputs: OutcomeInputs, previous: SprintOutcome | null, now: number): SprintOutcome {
  const p = plan.protocol;
  const baseline = group(plan, inputs.evidence, 'baseline', 'baseline', inputs.unusable);
  const retest = group(plan, inputs.evidence, 'retest', 'retest', inputs.unusable);
  const reasonCodes: string[] = [];
  let status: ImprovementStatus;
  let delta: number | null = null;
  let meeting: boolean | null = null;
  if (baseline.median == null) reasonCodes.push(`BASELINE_MISSING:${baseline.required - baseline.valid}`);
  if (retest.median == null) reasonCodes.push(`RETEST_MISSING:${retest.required - retest.valid}`);
  if (baseline.median == null || retest.median == null) {
    status = 'insufficient_evidence';
  } else {
    delta = Math.round((retest.median - baseline.median) * 1000) / 1000;
    meeting = retest.atThreshold >= p.minItemsAtThreshold;
    const improved = delta >= p.minMedianDelta - 1e-9;
    if (baseline.atThreshold >= p.minItemsAtThreshold) reasonCodes.push('BASELINE_ALREADY_MET');
    status = improved && meeting ? 'met_and_improved' : improved ? 'improved_not_met' : meeting ? 'met_not_improved' : 'not_met';
  }
  const inputHash = fnv1a(stableStringify({ b: baseline.refs, r: retest.refs, be: baseline.excluded, re: retest.excluded, p }));
  const rev = (previous?.revision ?? 0) + (previous?.inputHash === inputHash ? 0 : 1);
  return {
    id: previous?.inputHash === inputHash ? previous.id : `${plan.id}:r${rev}`,
    planId: plan.id, revision: rev, baseline, retest, delta, meetingTarget: meeting, improvementStatus: status, reasonCodes,
    changedConclusion: !!previous && previous.inputHash !== inputHash && previous.improvementStatus !== status,
    inputHash, computedAt: previous?.inputHash === inputHash ? previous.computedAt : now,
  };
}
