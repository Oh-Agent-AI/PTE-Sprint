/**
 * M2 study services: RS sprint with assessment plan, Study Kit generation, Lesson runs, Coach tool implementations.
 * Pure domain logic lives in sprint/, learning/, coach/; this file only reads/writes the local store.
 */
import { db, type CommandReceipt } from '../storage/db';
import { newId } from '../exam-core/ids';
import { trialConfig } from '../config/trial';
import { createPlan, IMPROVEMENT_ZH, type AssessmentPlan, type SprintOutcome } from '../sprint/assessment';
import { candidateHashOf, confirmCandidate, sealCandidate, type Goal, type Sprint, type SprintTask } from '../sprint/engine';
import { evidenceProjection, latestSprintOutcome, recordLearningExposure, reproject } from './services';
import { generateKit, lessonDefinition, type StudyArtifact, type StudyKit } from '../learning/studyKit';
import { continueRun, createRun, evaluateRun, pauseRun, resumeRun, startRun, submitStep, type LessonRun } from '../learning/lesson';
import { evaluateStep } from '../learning/evaluate';
import { latestOutcomes } from '../learner/model';
import { CoachExecutor, redactAssessment, type CoachContext, type ToolImpl, type ToolName } from '../coach/tools';
import { findQuestion } from '../exams/pte-academic/bank';
import { stepOf } from '../learning/lesson';

const DAY = 86_400_000;
const isoDay = (t: number) => new Date(t).toISOString().slice(0, 10);

// ---------------- Sprint with assessment plan ----------------

export interface RsSprintCandidate { sprint: Sprint; plan: AssessmentPlan; diff: { added: string[]; removed: string[] } }

/**
 * Propose an RS-focused sprint with a frozen AssessmentPlan. Baseline: reuse ≥ groupSize eligible strict RS samples
 * in the protocol band if present (frozen refs), else a baseline task is scheduled first.
 */
export async function proposeRsSprint(input: { goal: Goal; current: Sprint | null; previousOutcome?: SprintOutcome | null; now: number }): Promise<RsSprintCandidate> {
  const cfg = trialConfig();
  const p = cfg.rs;
  const proj = await evidenceProjection();
  const usable = proj.evidence.filter((e) => e.metricId === p.metricId && e.band === p.band && e.applicability.baseline).sort((a, b) => b.observedAt - a.observedAt);
  // Next round: the previous round's retest becomes the new baseline (frozen refs).
  const prevRetest = input.previousOutcome?.retest.refs.map((r) => r.evidenceId) ?? [];
  const baselineRefs = prevRetest.length >= p.groupSize ? prevRetest : usable.length >= p.groupSize ? usable.slice(0, p.groupSize).map((e) => e.id) : [];
  const plan = createPlan({ sprintId: null, protocol: p, trialVersion: cfg.version, baselineRefs, now: input.now });
  const days = Math.min(cfg.sprintDays, 7);
  const tasks: SprintTask[] = [];
  const t = (day: number, kind: SprintTask['kind'], rest: Omit<SprintTask, 'id' | 'day' | 'kind' | 'status'>): SprintTask => ({ id: newId('tsk'), day, kind, status: 'todo', ...rest });
  if (!baselineRefs.length) {
    tasks.push(t(0, 'baseline', { itemType: 'RS', count: p.groupSize, title: `RS 基线（严格 · ${p.groupSize} 道首见长句）`, purpose: '建立本轮可比基线：同一难度带、严格模式、首见题。', minutes: 4, doneCondition: `完成 ${p.groupSize} 道严格 RS` }));
  }
  for (let d = 0; d < days - 1; d++) {
    tasks.push(t(d, 'lesson', { lessonId: 'lesson-rs-chunk-ending', title: 'RS 课程 · 抓住句尾意群', purpose: '针对“句尾意群遗漏”：听辨 → 意群 → 渐退 → 新句复述。', minutes: Math.min(input.goal.dailyMinutes, cfg.lessonMinutes), doneCondition: '完成课程全部步骤（以实际提交为准）' }));
    if (d % 2 === 1) tasks.push(t(d, 'practice', { itemType: 'RS', count: 3, title: '保持练习 · RS × 3（学习题库）', purpose: '保持语感；练习题与测评题池隔离。', minutes: 3, doneCondition: '完成 3 题' }));
  }
  tasks.push(t(days - 1, 'stage_test', { itemType: 'RS', count: p.groupSize, title: `阶段复测（严格 · ${p.groupSize} 道未见 RS）`, purpose: `验证：同难度未见 RS，${p.groupSize} 题中至少 ${p.minItemsAtThreshold} 题有序匹配 ≥ ${Math.round(p.itemThreshold * 100)}%，且中位数较基线提升 ≥ ${Math.round(p.minMedianDelta * 100)} 个百分点。`, minutes: 4, doneCondition: `严格模式完成 ${p.groupSize} 道未见题并评分` }));
  const startDate = isoDay(input.now);
  const draft: Sprint = {
    id: newId('spr'), version: (input.current?.version ?? 0) + 1, status: 'draft', startDate, days, focusSkills: ['speaking.content'], tasks,
    rationale: [
      input.previousOutcome ? `上一轮结论：${IMPROVEMENT_ZH[input.previousOutcome.improvementStatus]}（中位数 ${pctx(input.previousOutcome.baseline.median)} → ${pctx(input.previousOutcome.retest.median)}）。` : '首个 RS 冲刺：先建立基线。',
      baselineRefs.length ? `基线沿用 ${baselineRefs.length} 条已有的严格首见样本（已冻结）。` : '尚无合格基线样本：第 1 天先做 RS 基线。',
      '阈值与样本量是试验参数（待校准），结论只适用于本轮内部指标，不代表 PTE 官方分数。',
    ],
    createdAt: input.now, appliedAt: null, supersedes: input.current?.id ?? null,
    goalText: `${days} 天内提升长句复述内容完整度（RS 有序内容匹配率）`, targetSkillIds: ['speaking.content'], assessmentPlanId: plan.id,
  };
  plan.sprintId = draft.id;
  const sealed = sealCandidate(draft, input.now, cfg.candidateTtlMs);
  const before = new Set((input.current?.tasks ?? []).filter((x) => x.status === 'todo').map((x) => x.title));
  const after = new Set(tasks.map((x) => x.title));
  return { sprint: sealed, plan, diff: { added: [...after].filter((x) => !before.has(x)), removed: [...before].filter((x) => !after.has(x)) } };
}
const pctx = (x: number | null) => (x == null ? '—' : `${Math.round(x * 100)}%`);

/** Store a candidate (draft) so it survives reloads and can be found from the Study Kit. */
export async function saveCandidate(c: RsSprintCandidate) {
  await db.saveSprint(c.sprint);
  await db.putRow('plans', { ...c.plan, status: 'draft' });
}

/**
 * Trusted confirmation (apply_sprint_update). Idempotent by requestId; bound to the hash the learner saw, the current
 * plan version and the candidate expiry. Only future tasks change; the old sprint keeps its history.
 */
export async function confirmSprint(candidateId: string, presentedHash: string, requestId: string): Promise<CommandReceipt> {
  const prior = await db.getReceipt(requestId);
  if (prior) return prior;
  const now = Date.now();
  const all = await db.listSprints();
  const cand = all.find((s) => s.id === candidateId);
  const current = all.find((s) => ['active', 'assessment_due', 'assessing', 'reviewing'].includes(s.status)) ?? null;
  const reject = (reasonCode: string) => db.putReceiptOnce({ id: requestId, command: 'apply_sprint_update', aggregateId: candidateId, newRevision: null, status: 'rejected', reasonCode, resultRef: null, at: now });
  if (!cand) return reject('NOT_FOUND');
  const r = confirmCandidate(cand, presentedHash, current, now);
  if ('rejected' in r) return reject(r.rejected.toUpperCase());
  if (current) await db.saveSprint({ ...current, status: current.status === 'reviewing' ? 'completed' : 'cancelled', closedReason: `superseded_by:${cand.id}` });
  await db.saveSprint(r.sprint);
  const plan = cand.assessmentPlanId ? await db.getRow<AssessmentPlan>('plans', cand.assessmentPlanId) : null;
  if (plan) await db.putRow('plans', { ...plan, status: 'active', frozenAt: now });
  await reproject();
  return db.putReceiptOnce({ id: requestId, command: 'apply_sprint_update', aggregateId: cand.id, newRevision: cand.version, status: 'ok', reasonCode: null, resultRef: cand.id, at: now });
}

export async function discardCandidate(candidateId: string) {
  const s = (await db.listSprints()).find((x) => x.id === candidateId);
  if (s && s.status === 'draft') await db.saveSprint({ ...s, status: 'cancelled', closedReason: 'discarded' });
}

export { candidateHashOf };

// ---------------- Study Kit ----------------

const kitJobs = new Map<string, Promise<StudyKit>>();

/** Generate (or return) the kit for the current evidence snapshot. Repeated clicks join the same job. */
export async function ensureStudyKit(input: { ownerId: string; sprintId: string | null; planId: string | null }): Promise<StudyKit> {
  const proj = await evidenceProjection();
  const outcomes = new Map(latestOutcomes(await db.listOutcomes()).map((o) => [o.attempt_id, o]));
  const rs = proj.evidence.filter((e) => e.metricId === 'rs.ordered_match' && e.applicability.diagnosis).sort((a, b) => a.observedAt - b.observedAt);
  const gen = generateKit({ ownerId: input.ownerId, sprintId: input.sprintId, assessmentPlanId: input.planId, evidence: { rs, outcomes }, now: Date.now() });
  const running = kitJobs.get(gen.kit.id);
  if (running) return running;
  const job = (async () => {
    const existing = await db.getRow<StudyKit>('kits', gen.kit.id);
    if (existing && existing.status !== 'failed') return existing;
    await db.putRow('kits', { ...gen.kit, status: 'generating' });
    for (const a of gen.artifacts) await db.putRow('artifacts', a);
    await db.putRow('kits', gen.kit);
    return gen.kit;
  })().finally(() => kitJobs.delete(gen.kit.id));
  kitJobs.set(gen.kit.id, job);
  return job;
}

export async function kitArtifacts(kitId: string): Promise<StudyArtifact[]> {
  return (await db.listRows<StudyArtifact>('artifacts')).filter((a) => a.kitId === kitId);
}

export async function annotateArtifact(id: string, annotation: string) {
  const a = await db.getRow<StudyArtifact>('artifacts', id);
  if (a) await db.putRow('artifacts', { ...a, annotation });
}

// ---------------- Lesson runs ----------------

export async function startLesson(input: { ownerId: string; definitionId: string; kitId?: string | null; sprintId?: string | null; taskId?: string | null; evidenceAttemptId?: string | null }): Promise<LessonRun> {
  // Resume an unfinished run of the same lesson instead of starting over.
  const open = (await db.listRows<LessonRun>('lessonRuns')).find((r) => r.definitionId === input.definitionId && !['completed', 'aborted'].includes(r.status) && (r.taskId ?? null) === (input.taskId ?? null));
  if (open) return open;
  const def = lessonDefinition(input.definitionId);
  if (!def) throw new Error(`unknown lesson ${input.definitionId}`);
  const run = startRun(createRun(def, { id: newId('lrun'), ownerId: input.ownerId, kitId: input.kitId, sprintId: input.sprintId, taskId: input.taskId, evidenceAttemptId: input.evidenceAttemptId, now: Date.now() }), Date.now()).run;
  const saved = await db.putIfRevision('lessonRuns', { ...run, revision: 0 }, 0);
  return saved;
}

export async function getRun(id: string) { return db.getRow<LessonRun>('lessonRuns', id); }

/** Submit + evaluate + persist (in that order). Returns the run in `feedback` state; replays are safe. */
export async function submitLessonStep(run: LessonRun, response: Record<string, unknown>, assistance: string[], requestId: string): Promise<LessonRun> {
  const def = lessonDefinition(run.definitionId)!;
  const a = submitStep(run, run.activeStepId, requestId, response, assistance, Date.now());
  if (a.rejected === 'duplicate') return (await getRun(run.id)) ?? run;
  if (a.rejected) throw new Error(a.rejected);
  const saved = await db.putIfRevision('lessonRuns', a.run, run.revision); // submission persisted before evaluation
  const step = stepOf(def, run.activeStepId);
  const ids = [step.params.itemId, ...((step.params.pairs as { itemId: string }[] | undefined) ?? []).map((p) => p.itemId)].filter((x): x is string => typeof x === 'string');
  for (const id of ids) await recordLearningExposure(id, 'lesson', run.id);
  const ev = evaluateRun({ ...saved, revision: saved.revision }, def, evaluateStep, Date.now());
  return db.putIfRevision('lessonRuns', ev.run, saved.revision);
}

/** Resume a run that crashed between submission and evaluation. */
export async function recoverLesson(run: LessonRun): Promise<LessonRun> {
  if (run.status !== 'evaluating') return run;
  const def = lessonDefinition(run.definitionId)!;
  return db.putIfRevision('lessonRuns', evaluateRun(run, def, evaluateStep, Date.now()).run, run.revision);
}

export async function continueLesson(run: LessonRun): Promise<LessonRun> {
  const def = lessonDefinition(run.definitionId)!;
  const r = continueRun(run, def, Date.now());
  if (r.rejected) return run;
  const saved = await db.putIfRevision('lessonRuns', r.run, run.revision);
  if (saved.status === 'completed' && saved.sprintId && saved.taskId) {
    const sp = (await db.listSprints()).find((s) => s.id === saved.sprintId);
    if (sp) await db.saveSprint({ ...sp, tasks: sp.tasks.map((t) => (t.id === saved.taskId && t.status === 'todo' ? { ...t, status: 'done', completedAt: Date.now(), linkedSessionId: saved.id } : t)) });
  }
  return saved;
}

export async function pauseLesson(run: LessonRun) { const r = pauseRun(run, Date.now()); return r.rejected ? run : db.putIfRevision('lessonRuns', r.run, run.revision); }
export async function resumeLesson(run: LessonRun) { const r = resumeRun(run, Date.now()); return r.rejected ? run : db.putIfRevision('lessonRuns', r.run, run.revision); }

// ---------------- Coach tools ----------------

export function makeCoach(input: { ownerId: string; workspaceId: string; strictExamActive: () => boolean; goal: () => Goal | null; sprint: () => Sprint | null }) {
  const ctx: CoachContext = {
    strictExamActive: input.strictExamActive, now: () => Date.now(), ownerId: input.ownerId, workspaceId: input.workspaceId,
    persistReceipt: (r) => db.putReceiptOnce(r), getReceipt: (id) => db.getReceipt(id),
  };
  const isAssessment = (qid: string) => findQuestion(qid)?.pool === 'assessment';
  const impls: Partial<Record<ToolName, ToolImpl>> = {
    get_exam_goal: async () => ({ status: 'available', data: input.goal() }),
    get_sprint_state: async () => { const s = input.sprint(); return { status: 'available', data: s && { id: s.id, version: s.version, status: s.status, goalText: s.goalText, planId: s.assessmentPlanId } }; },
    get_attempt_evidence: async (args, g) => {
      const proj = await evidenceProjection();
      const rows = proj.evidence.filter((e) => e.metricId === 'rs.ordered_match' && e.applicability.diagnosis && (!g.scope.evidenceIds.length || g.scope.evidenceIds.includes(e.id)))
        .slice(-Number(args.limit ?? 3)).map((e) => redactAssessment({ id: e.id, attemptId: e.attemptId, questionId: e.questionId, value: e.value, confidence: e.confidence, reasons: e.reasons.retest }, isAssessment));
      return { status: rows.length ? 'available' : 'partial', data: rows };
    },
    diagnose_skill: async () => {
      const proj = await evidenceProjection();
      const rs = proj.evidence.filter((e) => e.metricId === 'rs.ordered_match' && e.applicability.diagnosis);
      return { status: 'available', data: { candidate: true, skill: 'speaking.content', samples: rs.length, confidence: rs.length >= 3 ? 'medium' : 'unknown', branch: rs.length >= 3 ? 'chunk' : 'diagnose_more', note: '诊断候选：不写入能力结论。' } };
    },
    create_study_note: async (args) => {
      const kit = await ensureStudyKit({ ownerId: input.ownerId, sprintId: input.sprint()?.id ?? null, planId: input.sprint()?.assessmentPlanId ?? null });
      return { status: kit.status === 'ready' ? 'available' : kit.status === 'partial' ? 'partial' : 'failed', resultRef: `${kit.id}:note`, aggregateId: kit.id, data: { kitId: kit.id, minutes: args.minutes } };
    },
    create_lesson: async (args) => {
      const kit = await ensureStudyKit({ ownerId: input.ownerId, sprintId: input.sprint()?.id ?? null, planId: input.sprint()?.assessmentPlanId ?? null });
      const def = lessonDefinition(kit.generic ? 'lesson-rs-chunk-ending-generic' : 'lesson-rs-chunk-ending')!;
      return { status: 'available', resultRef: `${kit.id}:lesson`, aggregateId: kit.id, data: { kitId: kit.id, definitionId: def.id, title: def.title, minutes: Number(args.minutes ?? def.targetMinutes), steps: def.steps.filter((s) => s.kind !== 'handoff').length } };
    },
    start_retest: async () => { const s = input.sprint(); return { status: s?.assessmentPlanId ? 'available' : 'failed', resultRef: s?.assessmentPlanId ?? null, data: { planId: s?.assessmentPlanId, note: '已准备复测说明页；正式开始需在考试页由你操作。' } }; },
    get_verified_outcome: async () => { const s = input.sprint(); const o = s?.assessmentPlanId ? await latestSprintOutcome(s.assessmentPlanId) : null; return { status: o ? 'available' : 'partial', data: o && { status: o.improvementStatus, revision: o.revision, baseline: o.baseline.median, retest: o.retest.median, reasonCodes: o.reasonCodes } }; },
    propose_next_sprint: async () => {
      const s = input.sprint(); const goal = input.goal(); if (!goal) return { status: 'failed' };
      const o = s?.assessmentPlanId ? await latestSprintOutcome(s.assessmentPlanId) : null;
      const c = await proposeRsSprint({ goal, current: s, previousOutcome: o, now: Date.now() });
      await saveCandidate(c);
      return { status: 'available', resultRef: c.sprint.id, aggregateId: c.sprint.id, data: { candidateId: c.sprint.id, hash: c.sprint.candidateHash, diff: c.diff, rationale: c.sprint.rationale, expiresAt: c.sprint.expiresAt } };
    },
    apply_sprint_update: async (args) => {
      const r = await confirmSprint(String(args.candidateId), String(args.hash), `apply_${String(args.requestId)}`);
      return { status: r.status === 'ok' ? 'available' : 'failed', resultRef: r.resultRef, aggregateId: r.aggregateId, newRevision: r.newRevision, data: r };
    },
  };
  return new CoachExecutor(ctx, impls);
}

export const DAY_MS = DAY;

// ---------------- Plan-bound strict tests ----------------

/**
 * Assemble a strict RS group for a plan (baseline or retest): reserved assessment pool, protocol band, first-seen
 * only, families distinct, full group or nothing ("缺少可比新题"). Targets the given review when present.
 */
export async function startPlanTest(input: { userId: string; planId: string; role: 'baseline' | 'retest' | 'supplement'; targetReviewId?: string }): Promise<{ sessionId: string | null; missing: number }> {
  const plan = await db.getRow<AssessmentPlan>('plans', input.planId);
  if (!plan) throw new Error('plan not found');
  const { createTest } = await import('./actions');
  const n = input.role === 'supplement' ? 1 : plan.protocol.groupSize;
  // A plan retest targets one explicit review: the open RS content review raised by this plan's baseline (H1).
  let target = input.targetReviewId ?? plan.targetReviewId;
  if (!target && input.role !== 'baseline') {
    const sessions = await db.listSessions();
    const baseAttempts = new Set(sessions.filter((s) => s.blueprint.assessment?.planId === plan.id && s.blueprint.assessment.role === 'baseline').flatMap((s) => Object.values(s.answers).map((a) => a.attempt_id)));
    const reviews = (await db.listReviews()).filter((r) => r.type === 'RS' && r.status !== 'improved' && (baseAttempts.has(r.sourceAttemptId) || plan.baselineRefs.some((ref) => ref.startsWith(r.sourceOutcomeId))));
    target = reviews.sort((a, b) => b.createdAt - a.createdAt)[0]?.id;
    if (target) await db.putRow('plans', { ...plan, targetReviewId: target });
  }
  const { sessionId, shortfall } = await createTest(input.userId, {
    kind: input.role === 'baseline' ? 'baseline' : 'retest', mode: 'strict', counts: { RS: n }, requireUnseen: true, requireFull: true,
    pool: 'assessment', band: plan.protocol.band,
    title: input.role === 'baseline' ? 'RS 基线测评（严格 · 首见题）' : input.role === 'retest' ? 'RS 阶段复测（严格 · 未见题）' : 'RS 补测（严格 · 未见题）',
    assessment: { planId: plan.id, role: input.role, targetSkill: plan.targetSkillId, targetReviewId: target },
  });
  return { sessionId, missing: shortfall.RS ?? 0 };
}

export async function getPlan(id: string) { return db.getRow<AssessmentPlan>('plans', id); }
