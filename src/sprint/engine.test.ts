import { describe, expect, it } from 'vitest';
import { computeSkillStates } from '../learner/model';
import { applySprint, creditTasks, postponeTask, proposeSprint, sprintLength, todaysTasks, type Goal } from './engine';

const goal: Goal = { overall: 65, speaking: 65, writing: 65, reading: 65, listening: 65, examDate: null, dailyMinutes: 30, restDays: [], timezone: 'UTC' };
const today = new Date('2026-12-05T09:00:00Z');

describe('sprint engine', () => {
  it('no baseline → device check + diagnostic first, all skills unknown', () => {
    const skills = computeSkillStates([]);
    expect(skills.every((s) => s.estimate == null)).toBe(true);
    const sp = proposeSprint({ goal, skills, reviews: [], today, hasBaseline: false, now: 0 });
    expect(sp.status).toBe('draft');
    expect(sp.days).toBe(7);
    expect(sp.tasks.filter((t) => t.day === 0).map((t) => t.kind).slice(0, 2)).toEqual(['device_check', 'diagnostic']);
    expect(sp.tasks.at(-1)!.kind).toBe('stage_test');
  });
  it('respects daily time budget on regular days', () => {
    const sp = proposeSprint({ goal: { ...goal, dailyMinutes: 20 }, skills: computeSkillStates([]), reviews: [], today, hasBaseline: true, now: 0 });
    for (let d = 0; d < sp.days - 1; d++) {
      const mins = sp.tasks.filter((t) => t.day === d).reduce((a, t) => a + t.minutes, 0);
      expect(mins).toBeLessThanOrEqual(20);
    }
    for (const t of sp.tasks) { expect(t.purpose).toBeTruthy(); expect(t.doneCondition).toBeTruthy(); }
  });
  it('shortens sprint as exam approaches', () => {
    expect(sprintLength('2026-12-09', today)).toBe(3);
    expect(sprintLength('2027-02-01', today)).toBe(7);
  });
  it('rest days get no tasks', () => {
    const sp = proposeSprint({ goal: { ...goal, restDays: [0] }, skills: computeSkillStates([]), reviews: [], today, hasBaseline: true, now: 0 });
    const sundayIdx = [...Array(7).keys()].find((d) => new Date(today.getTime() + d * 86400000).getDay() === 0)!;
    expect(sp.tasks.filter((t) => t.day === sundayIdx)).toHaveLength(0);
  });
  it('apply is user-confirmed and idempotent', () => {
    const sp = proposeSprint({ goal, skills: computeSkillStates([]), reviews: [], today, hasBaseline: true, now: 0 });
    const a = applySprint(sp, 1)!;
    expect(a.status).toBe('active');
    expect(applySprint(a, 2)).toBeNull();
    const t = todaysTasks(a, today)[0];
    const p = postponeTask(a, t.id);
    expect(p.tasks.find((x) => x.id === t.id)!.day).toBe(t.day + 1);
  });
});

describe('creditTasks', () => {
  const sp = () => applySprint(proposeSprint({ goal, skills: computeSkillStates([]), reviews: [], today, hasBaseline: false, now: 0 }), 100)!;
  const diag = { id: 's1', kind: 'diagnostic' as const, mode: 'strict' as const, status: 'completed', completedAt: 200, answered: [] };
  it('credits the diagnostic task from a test started elsewhere, and the device check', () => {
    const s = creditTasks(sp(), [diag], 150);
    expect(s.tasks.find((t) => t.kind === 'diagnostic')!.status).toBe('done');
    expect(s.tasks.find((t) => t.kind === 'diagnostic')!.linkedSessionId).toBe('s1');
    expect(s.tasks.find((t) => t.kind === 'device_check')!.status).toBe('done');
  });
  it('ignores debug-timed, unfinished, or pre-sprint sessions', () => {
    const base = sp();
    expect(creditTasks(base, [{ ...diag, timeScale: 0.1 }], null)).toBe(base);
    expect(creditTasks(base, [{ ...diag, status: 'in_progress' }], null)).toBe(base);
    expect(creditTasks(base, [{ ...diag, completedAt: 50 }], null)).toBe(base);
    // Device check passed shortly before the sprint still counts; one older than a week does not.
    expect(creditTasks(base, [], 50).tasks.find((t) => t.kind === 'device_check')!.status).toBe('done');
    const late = { ...base, appliedAt: 100 + 8 * 86_400_000 };
    expect(creditTasks(late, [], 50).tasks.find((t) => t.kind === 'device_check')!.status).toBe('todo');
  });
  it('one session credits one task only', () => {
    const s = creditTasks(sp(), [diag], null);
    expect(creditTasks(s, [diag], null)).toBe(s);
  });
});
