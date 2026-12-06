/**
 * Sprint Engine (PRD §4). Rule-based planner:
 *   priority = goal gap × evidence confidence × trainability × urgency
 * Missing evidence → diagnose first. Every skill keeps a minimum practice share.
 * Plans are proposed as candidates; only applySprint() makes one active (versioned, immutable history).
 */
import { newId } from '../exam-core/ids';
import type { ItemType, SkillId } from '../exams/pte-academic/spec';
import type { SkillState } from '../learner/model';
import type { ReviewItem } from '../review/items';
import type { SprintOutcome } from './assessment';
import { fnv1a, stableStringify } from '../content/hash';

export type SprintStatus = 'draft' | 'active' | 'assessment_due' | 'assessing' | 'reviewing' | 'completed' | 'next_sprint' | 'paused' | 'cancelled' | 'incomplete';

export interface Goal {
  overall: number;              // target PTE overall (user-declared, 10–90)
  speaking: number; writing: number; reading: number; listening: number;
  examDate: string | null;      // ISO date or null = "not sure yet"
  dailyMinutes: number;
  restDays: number[];           // 0=Sun..6=Sat
  timezone: string;
}

export type TaskKind = 'diagnostic' | 'practice' | 'review' | 'retest' | 'stage_test' | 'device_check' | 'lesson' | 'baseline';

export interface SprintTask {
  id: string;
  day: number;                  // 0-based day within sprint
  kind: TaskKind;
  itemType?: ItemType;
  skill?: SkillId;
  count?: number;
  title: string;
  purpose: string;
  minutes: number;
  doneCondition: string;
  status: 'todo' | 'done' | 'skipped' | 'postponed';
  completedAt?: number;
  linkedSessionId?: string;
  /** Lesson definition to run (kind 'lesson'). */
  lessonId?: string;
}

export interface Sprint {
  id: string;
  version: number;
  status: SprintStatus;
  startDate: string;           // ISO date
  days: number;
  focusSkills: SkillId[];
  tasks: SprintTask[];
  rationale: string[];
  createdAt: number;
  appliedAt: number | null;
  /** Previous sprint version this one replaces (audit trail). */
  supersedes: string | null;
  /** M2: stage goal and the assessment plan that judges it (frozen at activation). */
  goalText?: string;
  targetSkillIds?: SkillId[];
  assessmentPlanId?: string | null;
  /** Hash of the candidate content the learner saw; confirmation must present the same hash. */
  candidateHash?: string;
  /** Candidate expiry; an expired candidate cannot be applied. */
  expiresAt?: number;
  /** Goal revision this plan was built against. */
  goalRevision?: number;
  /** Why the previous sprint ended (for history). */
  closedReason?: string;
}

export const TASK_MINUTES: Record<ItemType, number> = { RA: 1.5, RS: 0.75, WFD: 1 };
const TYPE_FOR_SKILL: Record<SkillId, ItemType[]> = {
  'speaking.content': ['RA', 'RS'],
  'speaking.fluency': ['RA'],
  'listening.recall': ['RS', 'WFD'],
  'writing.spelling': ['WFD'],
  'exam.time_management': ['RA', 'RS'],
};
const TRAINABILITY: Record<SkillId, number> = {
  'speaking.content': 0.8, 'speaking.fluency': 0.7, 'listening.recall': 0.9, 'writing.spelling': 1, 'exam.time_management': 0.6,
};

export function daysUntil(examDate: string | null, today: Date): number | null {
  if (!examDate) return null;
  const d = new Date(examDate + 'T00:00:00');
  const t = new Date(today.toISOString().slice(0, 10) + 'T00:00:00');
  return Math.round((d.getTime() - t.getTime()) / 86_400_000);
}

export function sprintLength(examDate: string | null, today: Date): number {
  const left = daysUntil(examDate, today);
  if (left == null) return 7;
  return Math.max(2, Math.min(7, left - 1));
}

/** Target expressed as a 0–1 practice level for gap computation (heuristic mapping, not a score conversion). */
function targetLevel(goal: Goal, skill: SkillId): number {
  const t = skill.startsWith('speaking') ? goal.speaking : skill.startsWith('listening') ? goal.listening : skill.startsWith('writing') ? goal.writing : goal.overall;
  return Math.min(0.95, 0.45 + (t - 30) / 100);
}

export interface Priority { skill: SkillId; score: number; reason: string }

export function prioritize(goal: Goal, skills: SkillState[], reviews: ReviewItem[], today: Date): Priority[] {
  const left = daysUntil(goal.examDate, today);
  const urgency = left == null ? 1 : left <= 14 ? 1.5 : left <= 30 ? 1.2 : 1;
  return skills.map((s) => {
    const due = reviews.filter((r) => r.skill === s.skill && (r.status === 'due' || r.status === 'diagnosed' || r.status === 'unresolved')).length;
    if (s.estimate == null) {
      return { skill: s.skill, score: 0.9 * urgency + due * 0.05, reason: `证据不足（${s.evidenceCount} 条），先诊断。` };
    }
    const gap = Math.max(0, targetLevel(goal, s.skill) - s.estimate);
    const conf = s.confidence === 'high' ? 1 : s.confidence === 'medium' ? 0.8 : 0.6;
    const score = (gap + 0.05) * conf * TRAINABILITY[s.skill] * urgency + due * 0.05;
    return { skill: s.skill, score, reason: `目标差距 ${(gap * 100).toFixed(0)}%，置信度 ${s.confidence}，待复习 ${due} 项。` };
  }).sort((a, b) => b.score - a.score);
}

export interface ProposeInput {
  goal: Goal;
  skills: SkillState[];
  reviews: ReviewItem[];
  today: Date;
  previous?: Sprint | null;
  hasBaseline: boolean;
  now: number;
}

export function proposeSprint(input: ProposeInput): Sprint {
  const { goal, skills, reviews, today } = input;
  const days = sprintLength(goal.examDate, today);
  const pri = prioritize(goal, skills, reviews, today);
  const focus = pri.slice(0, 2).map((p) => p.skill);
  const tasks: SprintTask[] = [];
  const startDate = today.toISOString().slice(0, 10);
  const budget = goal.dailyMinutes;
  const rationale: string[] = [];

  if (!input.hasBaseline) {
    tasks.push(task(0, 'device_check', { title: '设备检测', purpose: '确认耳机播放与麦克风录音正常，严格模考的前提。', minutes: 3, doneCondition: '播放与录音检测均通过' }));
    tasks.push(task(0, 'diagnostic', { title: '入门诊断（RA / RS / WFD）', purpose: '建立首份能力证据；仅覆盖 3 个题型，不输出完整 PTE 预测分。', minutes: 12, doneCondition: '严格模式完成全部题目' }));
    rationale.push('尚无基线证据：第 1 天安排设备检测与入门诊断。');
  }

  for (let d = 0; d < days; d++) {
    const date = new Date(today.getTime() + d * 86_400_000);
    const isRest = goal.restDays.includes(date.getDay());
    if (isRest) continue;
    const isLast = d === days - 1;
    let used = tasks.filter((t) => t.day === d).reduce((a, t) => a + t.minutes, 0);
    if (isLast) {
      tasks.push(task(d, 'stage_test', { title: '阶段测试（未见题）', purpose: '用未练过的同题型新题验证本轮训练是否迁移。', minutes: 12, doneCondition: '严格模式完成全部题目' }));
      used += 12;
      continue;
    }
    const dueCount = reviews.filter((r) => r.status === 'due' || r.status === 'diagnosed').length;
    if (dueCount > 0 && used + 5 <= budget) {
      tasks.push(task(d, 'review', { title: `复习错题（${Math.min(dueCount, 5)} 项）`, purpose: '回到具体错误证据，做针对性重练。', minutes: 5, doneCondition: '完成列出的复习项', count: Math.min(dueCount, 5) }));
      used += 5;
    }
    // Focus practice, alternating focus skills; keep at least one item of every type each day (minimum coverage).
    const types: ItemType[] = ['RA', 'RS', 'WFD'];
    const focusTypes = TYPE_FOR_SKILL[focus[d % focus.length]] ?? types;
    const mainType = focusTypes[d % focusTypes.length];
    const remain = Math.max(0, budget - used);
    const minimum = types.filter((t) => t !== mainType);
    const minCost = minimum.reduce((a, t) => a + TASK_MINUTES[t] * 2, 0);
    const mainCount = Math.max(3, Math.floor((remain - minCost) / TASK_MINUTES[mainType]));
    const mainMinutes = Math.ceil(mainCount * TASK_MINUTES[mainType]);
    if (used + mainMinutes <= budget || tasks.filter((t) => t.day === d).length === 0) {
      tasks.push(task(d, 'practice', {
        itemType: mainType, skill: focus[d % focus.length], count: mainCount,
        title: `专项练习 · ${mainType} × ${mainCount}`, purpose: `重点提升：${focus[d % focus.length]}。`,
        minutes: mainMinutes, doneCondition: `完成 ${mainCount} 题并查看反馈`,
      }));
      used += mainMinutes;
    }
    for (const t of minimum) {
      const m = Math.ceil(TASK_MINUTES[t] * 2);
      if (used + m > budget) break;
      tasks.push(task(d, 'practice', { itemType: t, count: 2, title: `保持练习 · ${t} × 2`, purpose: '保持其他题型的最低练习量，避免只押单一题型。', minutes: m, doneCondition: '完成 2 题' }));
      used += m;
    }
  }

  rationale.push(...pri.slice(0, 3).map((p) => `${p.skill}：${p.reason}`));
  if (goal.examDate) {
    const left = daysUntil(goal.examDate, today);
    rationale.push(`距离考试 ${left} 天，本轮 ${days} 天。计划不保证达到目标分数。`);
  } else {
    rationale.push('未设定考试日期，默认 7 天一轮。');
  }

  return {
    id: newId('spr'),
    version: (input.previous?.version ?? 0) + 1,
    status: 'draft',
    startDate,
    days,
    focusSkills: focus,
    tasks,
    rationale,
    createdAt: input.now,
    appliedAt: null,
    supersedes: input.previous?.id ?? null,
  };
}

function task(day: number, kind: TaskKind, rest: Omit<SprintTask, 'id' | 'day' | 'kind' | 'status'>): SprintTask {
  return { id: newId('tsk'), day, kind, status: 'todo', ...rest };
}

/** Hash over the parts of a candidate the learner reviews (tasks, focus, goal, plan binding). */
export function candidateHashOf(c: Sprint): string {
  return fnv1a(stableStringify({ v: c.version, d: c.days, s: c.startDate, f: c.focusSkills, g: c.goalText, p: c.assessmentPlanId ?? null, sup: c.supersedes, t: c.tasks.map((t) => [t.day, t.kind, t.itemType, t.count, t.title, t.minutes, t.lessonId]) }));
}

export function sealCandidate(c: Sprint, now: number, ttlMs: number): Sprint {
  const sealed = { ...c, expiresAt: now + ttlMs };
  return { ...sealed, candidateHash: candidateHashOf(sealed) };
}

/** Confirm a candidate. Idempotent; returns null for an already-applied or cancelled candidate. */
export function applySprint(candidate: Sprint, now: number): Sprint | null {
  if (candidate.status !== 'draft') return null;
  return { ...candidate, status: 'active', appliedAt: now };
}

export type ApplyRejection = 'not_draft' | 'expired' | 'hash_mismatch' | 'stale_base';
/**
 * Trusted confirmation (M2 §06 apply_sprint_update): bound to the candidate hash the learner saw, the plan version it
 * was built on and an expiry. The model never holds this; only the client's confirm button calls it.
 */
export function confirmCandidate(candidate: Sprint, presentedHash: string, current: Sprint | null, now: number): { sprint: Sprint } | { rejected: ApplyRejection } {
  if (candidate.status !== 'draft') return { rejected: 'not_draft' };
  if (candidate.expiresAt != null && now > candidate.expiresAt) return { rejected: 'expired' };
  if (!candidate.candidateHash || candidate.candidateHash !== presentedHash || candidateHashOf(candidate) !== presentedHash) return { rejected: 'hash_mismatch' };
  if ((current?.id ?? null) !== (candidate.supersedes ?? null)) return { rejected: 'stale_base' };
  return { sprint: { ...candidate, status: 'active', appliedAt: now } };
}

export function dayIndex(sprint: Sprint, today: Date): number {
  return Math.max(0, daysUntil(sprint.startDate, today) == null ? 0 : -daysUntil(sprint.startDate, today)!);
}

export function todaysTasks(sprint: Sprint, today: Date): SprintTask[] {
  const d = dayIndex(sprint, today);
  const overdue = sprint.tasks.filter((t) => t.day < d && t.status === 'todo');
  return [...overdue, ...sprint.tasks.filter((t) => t.day === d)];
}

export function updateTask(sprint: Sprint, taskId: string, patch: Partial<SprintTask>): Sprint {
  return { ...sprint, tasks: sprint.tasks.map((t) => (t.id === taskId ? { ...t, ...patch } : t)) };
}

/** Postpone: moves a task to the next day; completed history is untouched. */
export function postponeTask(sprint: Sprint, taskId: string): Sprint {
  return { ...sprint, tasks: sprint.tasks.map((t) => (t.id === taskId && t.status === 'todo' ? { ...t, day: Math.min(sprint.days - 1, t.day + 1), status: 'todo' } : t)) };
}

export function sprintProgress(sprint: Sprint): { done: number; total: number } {
  const total = sprint.tasks.filter((t) => t.status !== 'skipped').length;
  return { done: sprint.tasks.filter((t) => t.status === 'done').length, total };
}

/**
 * Sprint status. With an assessment plan, the stage verdict is projected from the SprintOutcome only:
 *   retest task done but outcome missing/insufficient → assessing (scoring or missing samples);
 *   outcome with a verdict → reviewing. Task completion alone never declares the stage assessed.
 * Overdue without the stage test → incomplete.
 */
export function evaluateSprintStatus(sprint: Sprint, today: Date, outcome: SprintOutcome | null = null): SprintStatus {
  if (!['active', 'assessment_due', 'assessing'].includes(sprint.status)) return sprint.status;
  const stage = sprint.tasks.find((t) => t.kind === 'stage_test');
  const day = dayIndex(sprint, today);
  if (stage?.status === 'done') {
    if (!sprint.assessmentPlanId) return 'reviewing';
    if (outcome && outcome.improvementStatus !== 'insufficient_evidence') return 'reviewing';
    if (outcome && outcome.retest.valid >= outcome.retest.required && outcome.baseline.valid < outcome.baseline.required) return 'reviewing';
    return 'assessing';
  }
  if (day >= sprint.days + 2) return 'incomplete';
  if (day >= sprint.days - 1) return 'assessment_due';
  return 'active';
}

export const DEVICE_CHECK_VALID_MS = 7 * 86_400_000;

/** Minimal session facts needed to credit a task (kept structural to avoid importing exam-core here). */
export interface CompletedSessionFacts {
  id: string;
  kind: 'diagnostic' | 'type_timed' | 'mini_mock' | 'retest' | 'practice' | 'baseline';
  mode: 'strict' | 'practice';
  status: string;
  timeScale?: number;
  completedAt: number | null;
  answered: { type: 'RA' | 'RS' | 'WFD' }[];
  planId?: string;
  role?: 'baseline' | 'retest' | 'supplement';
}

/**
 * Credit open tasks from work the learner did outside the task button (e.g. started the diagnostic from Test).
 * Rules: the session must be real (no debug timing), finished after the sprint was applied, and of the matching kind:
 *   device_check ← device check passed after apply
 *   diagnostic   ← strict diagnostic or mini mock, completed
 *   stage_test   ← strict retest of unseen items, completed
 *   practice     ← any session with ≥ count answers of the task's item type
 * Each session credits at most one task. Returns the same object when nothing changes.
 */
export function creditTasks(sprint: Sprint, sessions: CompletedSessionFacts[], deviceCheckAt: number | null): Sprint {
  if (sprint.appliedAt == null) return sprint;
  const used = new Set(sprint.tasks.map((t) => t.linkedSessionId).filter(Boolean));
  const eligible = sessions
    .filter((s) => !s.timeScale && s.completedAt != null && s.completedAt >= sprint.appliedAt! && (s.status === 'completed' || s.status === 'abandoned') && !used.has(s.id))
    .sort((a, b) => a.completedAt! - b.completedAt!);
  let changed = false;
  const tasks = sprint.tasks.map((t) => {
    if (t.status !== 'todo') return t;
    // A device check passed within the last week counts (devices rarely change between onboarding and the first sprint).
    if (t.kind === 'device_check' && deviceCheckAt != null && deviceCheckAt >= sprint.appliedAt! - DEVICE_CHECK_VALID_MS) {
      changed = true;
      return { ...t, status: 'done' as const, completedAt: deviceCheckAt };
    }
    const match = eligible.find((s) => {
      if (used.has(s.id)) return false;
      if (t.kind === 'diagnostic') return s.mode === 'strict' && s.status === 'completed' && (s.kind === 'diagnostic' || s.kind === 'mini_mock');
      if (t.kind === 'baseline') return s.mode === 'strict' && s.status === 'completed' && s.role === 'baseline' && (!sprint.assessmentPlanId || s.planId === sprint.assessmentPlanId);
      // With a plan, only that plan's retest session completes the stage test.
      if (t.kind === 'stage_test') return s.mode === 'strict' && s.status === 'completed' && s.kind === 'retest' && (!sprint.assessmentPlanId || (s.planId === sprint.assessmentPlanId && s.role !== 'baseline'));
      if (t.kind === 'practice' && t.itemType) return s.answered.filter((a) => a.type === t.itemType).length >= (t.count ?? 1);
      return false;
    });
    if (!match) return t;
    used.add(match.id);
    changed = true;
    return { ...t, status: 'done' as const, completedAt: match.completedAt!, linkedSessionId: match.id };
  });
  return changed ? { ...sprint, tasks } : sprint;
}
