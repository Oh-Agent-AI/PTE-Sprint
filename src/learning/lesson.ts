/**
 * Lesson Runtime (M2 §07). Declarative LessonDefinition + pure, resumable LessonRun state machine.
 *
 *   ready → in_progress → awaiting_response → evaluating → feedback → (next step) … → completed
 *   plus paused, aborted, blocked.
 *
 * Every submission is stored (with its requestId) before evaluation, and every transition bumps `revision`;
 * the UI persists the run before showing a step as done, so a restart resumes at the last submitted step.
 * Evaluation is deterministic (learning/evaluate.ts). Unknown branch targets go to the definition's supplement step.
 */
export const LESSON_SCHEMA_VERSION = 1;

export type StepKind = 'explanation' | 'listen_choice' | 'chunking' | 'shadowing' | 'partial_dictation' | 'flashcard' | 'quiz' | 'handoff';
export const REGISTERED_COMPONENTS: readonly StepKind[] = ['explanation', 'listen_choice', 'chunking', 'shadowing', 'partial_dictation', 'flashcard', 'quiz', 'handoff'];

export interface BranchRule { when: { metric: string; op: '>=' | '<'; value: number }; next: string; reason: string }

export interface StepDef {
  id: string;
  kind: StepKind;
  title: string;
  minutes: number;
  /** Why this step (shown to the learner). */
  why: string;
  /** Completion rule in words (shown). */
  doneWhen: string;
  params: Record<string, unknown>;
  branches?: BranchRule[];
  next?: string;            // default next step id, or 'END'
  requires?: ('mic' | 'audio')[];
}

export interface LessonDefinition {
  id: string;
  version: number;
  schemaVersion: number;
  title: string;
  objective: string;
  skillId: string;
  targetMinutes: number;
  /** Learning-pool item ids used by the lesson (validated: never assessment items). */
  contentRefs: string[];
  entryStepId: string;
  supplementStepId: string;
  steps: StepDef[];
  generatorVersion: string;
  /** Generic fallback course (no personal evidence). */
  generic: boolean;
}

export type RunStatus = 'ready' | 'in_progress' | 'awaiting_response' | 'evaluating' | 'feedback' | 'completed' | 'paused' | 'aborted' | 'blocked';

export interface Evaluation {
  metrics: Record<string, number>;
  feedback: string;
  next: string;
  reason: string;
  /** Evaluation could not run (e.g. no transcript) → learner can retry the step. */
  retry?: boolean;
}

export interface StepSubmission {
  requestId: string;
  stepId: string;
  response: Record<string, unknown>;
  submittedAt: number;
  evaluation?: Evaluation;
  /** Assistance used inside the step (replay, slow, text shown, typed instead of spoken). */
  assistance: string[];
}

export interface LessonRun {
  id: string;
  ownerId: string;
  definitionId: string;
  definitionVersion: number;
  kitId: string | null;
  sprintId: string | null;
  taskId: string | null;
  evidenceAttemptId: string | null;
  status: RunStatus;
  activeStepId: string;
  completedStepIds: string[];
  /** Steps in visiting order (branch path). */
  path: string[];
  submissions: StepSubmission[];
  revision: number;
  createdAt: number;
  updatedAt: number;
  pausedFrom?: RunStatus;
  blockedReason?: string;
}

export interface RunResult { run: LessonRun; rejected?: string }

export function stepOf(def: LessonDefinition, id: string): StepDef {
  const s = def.steps.find((x) => x.id === id);
  if (!s) throw new Error(`unknown step ${id}`);
  return s;
}

export function validateDefinition(def: LessonDefinition, isLearningItem: (id: string) => boolean): string[] {
  const p: string[] = [];
  const ids = new Set(def.steps.map((s) => s.id));
  if (!ids.has(def.entryStepId)) p.push('entry step missing');
  if (!ids.has(def.supplementStepId)) p.push('supplement step missing');
  for (const s of def.steps) {
    if (!REGISTERED_COMPONENTS.includes(s.kind)) p.push(`${s.id}: unregistered component ${s.kind}`);
    for (const t of [s.next, ...(s.branches ?? []).map((b) => b.next)]) if (t && t !== 'END' && !ids.has(t)) p.push(`${s.id}: branch to unknown step ${t}`);
  }
  for (const r of def.contentRefs) if (!isLearningItem(r)) p.push(`content ${r} is not a learning-pool item`);
  return p;
}

export function createRun(def: LessonDefinition, input: { id: string; ownerId: string; kitId?: string | null; sprintId?: string | null; taskId?: string | null; evidenceAttemptId?: string | null; now: number }): LessonRun {
  return {
    id: input.id, ownerId: input.ownerId, definitionId: def.id, definitionVersion: def.version, kitId: input.kitId ?? null,
    sprintId: input.sprintId ?? null, taskId: input.taskId ?? null, evidenceAttemptId: input.evidenceAttemptId ?? null,
    status: 'ready', activeStepId: def.entryStepId, completedStepIds: [], path: [def.entryStepId], submissions: [],
    revision: 0, createdAt: input.now, updatedAt: input.now,
  };
}

const bump = (r: LessonRun, now: number, patch: Partial<LessonRun>): LessonRun => ({ ...r, ...patch, revision: r.revision + 1, updatedAt: now });

export function startRun(run: LessonRun, now: number): RunResult {
  if (run.status !== 'ready') return { run, rejected: 'not_ready' };
  return { run: bump(run, now, { status: 'awaiting_response' }) };
}

/** Store the learner's response for the active step. Idempotent by requestId. */
export function submitStep(run: LessonRun, stepId: string, requestId: string, response: Record<string, unknown>, assistance: string[], now: number): RunResult {
  if (run.submissions.some((s) => s.requestId === requestId)) return { run, rejected: 'duplicate' };
  if (run.status !== 'awaiting_response') return { run, rejected: `invalid_status:${run.status}` };
  if (stepId !== run.activeStepId) return { run, rejected: 'stale_step' };
  return { run: bump(run, now, { status: 'evaluating', submissions: [...run.submissions, { requestId, stepId, response, submittedAt: now, assistance }] }) };
}

export type Evaluator = (step: StepDef, response: Record<string, unknown>) => Omit<Evaluation, 'next' | 'reason'>;

export function chooseNext(def: LessonDefinition, step: StepDef, metrics: Record<string, number>): { next: string; reason: string } {
  for (const b of step.branches ?? []) {
    const v = metrics[b.when.metric];
    if (v == null) continue;
    if (b.when.op === '>=' ? v >= b.when.value : v < b.when.value) return { next: b.next, reason: b.reason };
  }
  if (step.branches?.length && step.branches.every((b) => metrics[b.when.metric] == null)) {
    // Missing metric for a branching step: deterministic supplementary diagnosis.
    return { next: def.supplementStepId, reason: '缺少判断依据，先做一个简短的补充诊断。' };
  }
  return { next: step.next ?? 'END', reason: '' };
}

/** Evaluate the pending submission (also used on resume after a crash in `evaluating`). */
export function evaluateRun(run: LessonRun, def: LessonDefinition, evaluator: Evaluator, now: number): RunResult {
  if (run.status !== 'evaluating') return { run, rejected: 'not_evaluating' };
  const subIdx = run.submissions.length - 1;
  const sub = run.submissions[subIdx];
  const step = stepOf(def, sub.stepId);
  let ev: Evaluation;
  try {
    const r = evaluator(step, sub.response);
    const nx = r.retry ? { next: step.id, reason: '' } : chooseNext(def, step, r.metrics);
    ev = { ...r, ...nx };
  } catch (e) {
    ev = { metrics: {}, feedback: `评估失败：${e instanceof Error ? e.message : String(e)}。可重试本步。`, next: step.id, reason: '', retry: true };
  }
  const submissions = [...run.submissions];
  submissions[subIdx] = { ...sub, evaluation: ev };
  return { run: bump(run, now, { status: 'feedback', submissions }) };
}

/** Continue after feedback: retry the same step, or move along the branch. */
export function continueRun(run: LessonRun, def: LessonDefinition, now: number): RunResult {
  if (run.status !== 'feedback') return { run, rejected: 'not_feedback' };
  const ev = run.submissions.at(-1)?.evaluation;
  if (!ev) return { run, rejected: 'no_evaluation' };
  if (ev.retry) return { run: bump(run, now, { status: 'awaiting_response' }) };
  const completed = run.completedStepIds.includes(run.activeStepId) ? run.completedStepIds : [...run.completedStepIds, run.activeStepId];
  if (ev.next === 'END') return { run: bump(run, now, { status: 'completed', completedStepIds: completed }) };
  const known = def.steps.some((s) => s.id === ev.next);
  const next = known ? ev.next : def.supplementStepId;
  return { run: bump(run, now, { status: 'awaiting_response', activeStepId: next, completedStepIds: completed, path: [...run.path, next] }) };
}

export function pauseRun(run: LessonRun, now: number): RunResult {
  if (['completed', 'aborted', 'paused'].includes(run.status)) return { run, rejected: 'cannot_pause' };
  return { run: bump(run, now, { status: 'paused', pausedFrom: run.status }) };
}

export function resumeRun(run: LessonRun, now: number): RunResult {
  if (run.status !== 'paused' && run.status !== 'blocked') return { run, rejected: 'not_paused' };
  const back = run.pausedFrom && run.pausedFrom !== 'blocked' && run.pausedFrom !== 'ready' ? run.pausedFrom : 'awaiting_response';
  return { run: bump(run, now, { status: back, pausedFrom: undefined, blockedReason: undefined }) };
}

export function blockRun(run: LessonRun, reason: string, now: number): RunResult {
  if (run.status === 'completed' || run.status === 'aborted') return { run, rejected: 'finished' };
  return { run: bump(run, now, { status: 'blocked', blockedReason: reason, pausedFrom: run.status }) };
}

export function abortRun(run: LessonRun, now: number): RunResult {
  if (run.status === 'completed' || run.status === 'aborted') return { run, rejected: 'finished' };
  return { run: bump(run, now, { status: 'aborted' }) };
}

/** Learning-side training evidence of a run (separate from exam SkillEvidence). */
export function trainingSummary(run: LessonRun): { stepId: string; metrics: Record<string, number>; assistance: string[] }[] {
  return run.submissions.filter((s) => s.evaluation && !s.evaluation.retry).map((s) => ({ stepId: s.stepId, metrics: s.evaluation!.metrics, assistance: s.assistance }));
}
