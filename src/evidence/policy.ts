/**
 * Evidence Policy (M2 §09, H2). One pure service decides, per scored attempt revision and per metric, whether the
 * evidence may be used for (a) learning diagnosis, (b) a baseline, (c) an independent retest — with reason codes.
 * Learner model, Review, Sprint outcome, Coach and reports all read this projection; none re-implements the rules.
 */
import type { VerifiedOutcome } from '../assessment/types';
import type { ExamSession, SubmittedAnswer } from '../exam-core/types';
import { findQuestion, seenReason, type ExposureIndex, type QuestionVersion } from '../exams/pte-academic/bank';
import type { ItemType, SkillId } from '../exams/pte-academic/spec';
import { ORDERED_MATCH_VERSION } from '../assessment/ordered';

export const EVIDENCE_POLICY_VERSION = 'evidence-policy-v1';

export type ReasonCode =
  | 'ASSISTED' | 'PRACTICE_MODE' | 'SEEN_ITEM' | 'DUPLICATE_FAMILY' | 'SELF_CHECK'
  | 'AUDIO_INVALID' | 'ASR_LOW_CONFIDENCE' | 'INTERRUPTED' | 'DEBUG' | 'VOIDED' | 'UNKNOWN_PROVENANCE'
  | 'PENDING' | 'EVALUATION_FAILED' | 'NOT_COMPARABLE' | 'LEARNING_POOL' | 'NOT_IN_PLAN';

export const REASON_ZH: Record<ReasonCode, string> = {
  ASSISTED: '使用了练习辅助', PRACTICE_MODE: '练习模式', SEEN_ITEM: '此前已见过该题', DUPLICATE_FAMILY: '与已见题同族或近似',
  SELF_CHECK: '依据人工自查修订', AUDIO_INVALID: '音频或录音异常', ASR_LOW_CONFIDENCE: '语音识别不可靠', INTERRUPTED: '作答被中断',
  DEBUG: '调试加速计时', VOIDED: '会话作废/提前退出', UNKNOWN_PROVENANCE: '旧版记录，来源与曝光无法核实', PENDING: '等待评分',
  EVALUATION_FAILED: '评估失败', NOT_COMPARABLE: '规则或难度不可比', LEARNING_POOL: '学习题库题目（非测评池）', NOT_IN_PLAN: '不属于当前测评计划',
};

export type Use = 'diagnosis' | 'baseline' | 'retest';

export interface SkillEvidence {
  id: string;                     // `${outcomeId}:${metricId}`
  attemptId: string;
  outcomeId: string;
  outcomeRevision: number;
  sessionId: string;
  questionId: string;
  familyId: string | null;
  band: string | null;
  itemType: ItemType;
  skillId: SkillId;
  metricId: string;
  metricVersion: string;
  value: number;
  unit: 'ratio';
  /** Per-use eligibility. Diagnosis can be true while baseline/retest are false. */
  applicability: Record<Use, boolean>;
  reasons: Record<Use, ReasonCode[]>;
  /** Learning-side context labels (assistance used, familiarity) — shown, not used as exclusions for diagnosis. */
  labels: string[];
  mode: 'strict' | 'practice';
  confidence: VerifiedOutcome['confidence'];
  policyVersion: string;
  observedAt: number;
  assessment?: ExamSession['blueprint']['assessment'];
}

/** Attempt-level classification (also used for outcomes with no usable metric: pending/failed). */
export interface AttemptClassification {
  attemptId: string;
  outcomeId: string | null;
  sessionId: string;
  questionId: string;
  reasons: Record<Use, ReasonCode[]>;
  unseenAtStart: boolean;
  evidence: SkillEvidence[];
}

interface MetricRule { metricId: string; skill: SkillId; version: string; transcriptDerived: boolean; read(o: VerifiedOutcome): number | null }
const metric = (o: VerifiedOutcome, k: string) => o.metrics.find((m) => m.key === k)?.value ?? null;

/** Which observable metric speaks to which skill, per item type. A composite practice score is never spread over skills. */
export const METRIC_RULES: Record<ItemType, MetricRule[]> = {
  RS: [
    { metricId: 'rs.ordered_match', skill: 'speaking.content', version: ORDERED_MATCH_VERSION, transcriptDerived: true, read: (o) => metric(o, 'ordered_match') },
    { metricId: 'spoken.fluency_index', skill: 'speaking.fluency', version: 'fluency-v2', transcriptDerived: false, read: (o) => metric(o, 'fluency_index') },
    { metricId: 'spoken.on_time_start', skill: 'exam.time_management', version: 'onset-2500ms-v1', transcriptDerived: false, read: (o) => { const v = metric(o, 'onset_ms'); return v == null ? null : v <= 2500 ? 1 : 0; } },
  ],
  RA: [
    { metricId: 'ra.content_ratio', skill: 'speaking.content', version: 'content-v2', transcriptDerived: true, read: (o) => metric(o, 'content_ratio') },
    { metricId: 'spoken.fluency_index', skill: 'speaking.fluency', version: 'fluency-v2', transcriptDerived: false, read: (o) => metric(o, 'fluency_index') },
    { metricId: 'spoken.on_time_start', skill: 'exam.time_management', version: 'onset-2500ms-v1', transcriptDerived: false, read: (o) => { const v = metric(o, 'onset_ms'); return v == null ? null : v <= 2500 ? 1 : 0; } },
  ],
  WFD: [
    { metricId: 'wfd.word_accuracy', skill: 'listening.recall', version: 'wfd-words-v2', transcriptDerived: false, read: (o) => { const c = metric(o, 'words_correct'), t = metric(o, 'words_total'); return c == null || !t ? null : Math.round((c / t) * 1000) / 1000; } },
    { metricId: 'wfd.spelling_accuracy', skill: 'writing.spelling', version: 'wfd-words-v2', transcriptDerived: false, read: (o) => { const m = metric(o, 'misspelled'), t = metric(o, 'words_total'); return m == null || !t ? null : Math.round((1 - m / t) * 1000) / 1000; } },
  ],
};

export interface ClassifyInput {
  session: ExamSession;
  answer: SubmittedAnswer;
  /** Latest outcome revision for the attempt; undefined = not scored yet. */
  outcome?: VerifiedOutcome;
  /** Exposures that happened before this item was first shown in this session (excluding this session). */
  priorExposure: ExposureIndex;
}

const ASR_TRUST_ERROR = 'transcript_unavailable';

/** Acceptance-harness switch (see testing/hooks.ts): lets synthetic sessions count. Off in the product. */
let acceptSynthetic = false;
export function setAcceptSynthetic(v: boolean) { acceptSynthetic = v; }

export function classifyAttempt(input: ClassifyInput): AttemptClassification {
  const { session, answer, outcome } = input;
  const q: QuestionVersion | undefined = findQuestion(answer.questionId);
  const idx = answer.itemIndex;
  const itemAnoms = session.itemAnomalies?.[idx] ?? [];
  const base: ReasonCode[] = [];      // excluded from baseline & retest (whole attempt)
  const always: ReasonCode[] = [];    // excluded from every use
  const labels: string[] = [];

  if (session.timeScale) always.push('DEBUG');
  if (session.synthetic && !acceptSynthetic) always.push('DEBUG');
  if (session.synthetic) labels.push('合成验收数据');
  if (session.revision == null) base.push('UNKNOWN_PROVENANCE');
  if (!q) always.push('UNKNOWN_PROVENANCE');
  if (session.mode !== 'strict') base.push('PRACTICE_MODE');
  if (answer.assistance.length) { base.push('ASSISTED'); labels.push(`辅助：${answer.assistance.join(', ')}`); }
  if (session.status === 'abandoned' && session.mode === 'strict') base.push('VOIDED');
  if (itemAnoms.includes('interrupted') || (answer.answer.kind === 'audio' && answer.answer.endedBy === 'device_error' && session.anomalies.some((a) => a === `interrupted@${idx}`))) base.push('INTERRUPTED');
  if (itemAnoms.some((a) => a.startsWith('audio_') || a.startsWith('recording_'))) base.push('AUDIO_INVALID');
  if (session.anomalies.includes(`window_hidden@${idx}`)) base.push('NOT_COMPARABLE');
  if (q && q.pool === 'learning') base.push('LEARNING_POOL');
  const seen = q ? seenReason(q, input.priorExposure) : null;
  if (seen) { base.push(seen); labels.push(seen === 'SEEN_ITEM' ? '熟悉：原题' : '熟悉：同族/近似题'); }

  let outcomeReasons: ReasonCode[] = [];
  if (!outcome) outcomeReasons = ['PENDING'];
  else if (outcome.verification_status === 'failed') outcomeReasons = outcome.invalid_reason?.includes('设备') || outcome.invalid_reason?.includes('录音') ? ['AUDIO_INVALID'] : ['EVALUATION_FAILED'];
  else if (outcome.verification_status === 'pending') outcomeReasons = ['PENDING'];
  const selfCheck = !!outcome?.evidence_refs.includes('transcript:self_check');
  const asrUntrusted = !!outcome && outcome.errors.some((e) => e.code === ASR_TRUST_ERROR);

  const evidence: SkillEvidence[] = [];
  const blanket = { diagnosis: [...always, ...outcomeReasons], baseline: [...always, ...base, ...outcomeReasons], retest: [...always, ...base, ...outcomeReasons] };
  if (outcome && q && outcomeReasons.length === 0) {
    for (const rule of METRIC_RULES[q.type]) {
      const value = rule.read(outcome);
      if (value == null) continue;
      const scoped: ReasonCode[] = [];
      if (rule.transcriptDerived && selfCheck) scoped.push('SELF_CHECK');
      if (rule.transcriptDerived && asrUntrusted) scoped.push('ASR_LOW_CONFIDENCE');
      if (rule.transcriptDerived && outcome.confidence === 'low' && !selfCheck) scoped.push('ASR_LOW_CONFIDENCE');
      const diag = [...always, ...scoped.filter((r) => r === 'ASR_LOW_CONFIDENCE')];
      const strictUse = uniq([...always, ...base, ...scoped]);
      evidence.push({
        id: `${outcome.id}:${rule.metricId}`, attemptId: answer.attempt_id, outcomeId: outcome.id, outcomeRevision: outcome.revision,
        sessionId: session.id, questionId: answer.questionId, familyId: q.familyId, band: q.band, itemType: q.type,
        skillId: rule.skill, metricId: rule.metricId, metricVersion: rule.version, value, unit: 'ratio',
        applicability: { diagnosis: diag.length === 0, baseline: strictUse.length === 0, retest: strictUse.length === 0 },
        reasons: { diagnosis: uniq(diag), baseline: strictUse, retest: strictUse },
        labels: selfCheck && rule.transcriptDerived ? [...labels, '内容依据自查'] : labels,
        mode: session.mode, confidence: outcome.confidence, policyVersion: EVIDENCE_POLICY_VERSION, observedAt: answer.submittedAt,
        assessment: session.blueprint.assessment,
      });
    }
  }
  return {
    attemptId: answer.attempt_id, outcomeId: outcome?.id ?? null, sessionId: session.id, questionId: answer.questionId,
    reasons: { diagnosis: uniq(blanket.diagnosis), baseline: uniq(blanket.baseline), retest: uniq(blanket.retest) },
    unseenAtStart: !seen, evidence,
  };
}

function uniq<T>(xs: T[]): T[] { return [...new Set(xs)]; }

export interface ExposureLike { questionId: string; familyId: string; textHash: string; sourceId: string; firstExposedAt: number }

/**
 * Exposure index "as of" an item's first exposure in a session: everything the learner saw elsewhere before.
 * Legacy sessions (no exposure ledger) fall back to their answered questions.
 */
export function priorExposureFor(sessionId: string, at: number, exposures: readonly ExposureLike[], textOf: (qid: string) => string | undefined): ExposureIndex {
  const prior = exposures.filter((x) => x.sourceId !== sessionId && x.firstExposedAt < at);
  return {
    questionIds: new Set(prior.map((x) => x.questionId)),
    familyIds: new Set(prior.map((x) => x.familyId)),
    textHashes: new Set(prior.map((x) => x.textHash)),
    texts: prior.map((x) => textOf(x.questionId)).filter((t): t is string => !!t),
  };
}

/** Latest revision per attempt. */
export function latestByAttempt(outcomes: readonly VerifiedOutcome[]): Map<string, VerifiedOutcome> {
  const m = new Map<string, VerifiedOutcome>();
  for (const o of outcomes) { const c = m.get(o.attempt_id); if (!c || o.revision > c.revision) m.set(o.attempt_id, o); }
  return m;
}

/** Classify every submitted answer of every session (the shared projection). */
export function classifyAll(sessions: readonly ExamSession[], outcomes: readonly VerifiedOutcome[], exposures: readonly ExposureLike[]): AttemptClassification[] {
  const latest = latestByAttempt(outcomes);
  const textOf = (qid: string) => findQuestion(qid)?.text;
  const out: AttemptClassification[] = [];
  for (const s of sessions) {
    for (const a of Object.values(s.answers)) {
      const at = s.exposedAt?.[a.itemIndex] ?? s.startedAt ?? a.submittedAt;
      out.push(classifyAttempt({ session: s, answer: a, outcome: latest.get(a.attempt_id), priorExposure: priorExposureFor(s.id, at, exposures, textOf) }));
    }
  }
  return out;
}

/** Legacy backfill: sessions without an exposure ledger expose the questions they answered (conservative). */
export function legacyExposures(sessions: readonly ExamSession[]): ExposureLike[] {
  const out: ExposureLike[] = [];
  for (const s of sessions) for (const a of Object.values(s.answers)) {
    const q = findQuestion(a.questionId);
    out.push({ questionId: a.questionId, familyId: q?.familyId ?? `fam-${a.questionId}`, textHash: q?.textHash ?? a.questionId, sourceId: s.id, firstExposedAt: s.exposedAt?.[a.itemIndex] ?? s.startedAt ?? a.submittedAt });
  }
  return out;
}
