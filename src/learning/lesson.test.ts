import { describe, expect, it } from 'vitest';
import { continueRun, createRun, evaluateRun, pauseRun, resumeRun, startRun, submitStep, validateDefinition, type LessonRun } from './lesson';
import { rsChunkCourse } from './rsCourse';
import { evaluateStep } from './evaluate';
import { findQuestion, getQuestion } from '../exams/pte-academic/bank';
import { generateKit } from './studyKit';

const def = rsChunkCourse({ generic: false });
const step = (r: LessonRun, response: Record<string, unknown>, n: number) => {
  let x = submitStep(r, r.activeStepId, `req-${n}`, response, [], n).run;
  x = evaluateRun(x, def, evaluateStep, n).run;
  return continueRun(x, def, n).run;
};

describe('Lesson Runtime (M2 §07)', () => {
  it('fixed RS course is valid and uses only learning-pool items', () => {
    expect(validateDefinition(def, (id) => findQuestion(id)?.pool === 'learning')).toEqual([]);
  });
  it('listen branch: errors → weak-form step; correct → chunking', () => {
    let r = startRun(createRun(def, { id: 'r', ownerId: 'u', now: 0 }), 0).run;
    r = step(r, {}, 1);
    expect(r.activeStepId).toBe('listen');
    const wrong = step(r, { answers: [1, 1] }, 2);
    expect(wrong.activeStepId).toBe('weakform');
    const right = step(r, { answers: [0, 1] }, 3);
    expect(right.activeStepId).toBe('chunk');
  });
  it('evidence with unreliable recording → recapture branch', () => {
    let r = startRun(createRun(def, { id: 'r', ownerId: 'u', now: 0 }), 0).run;
    r = step(r, { needsRecapture: true }, 1);
    expect(r.activeStepId).toBe('recapture');
  });
  it('transfer below threshold → remodel; full → wrapup; no transcript → retry same step', () => {
    let r = startRun(createRun(def, { id: 'r', ownerId: 'u', now: 0 }), 0).run;
    r = step(r, {}, 1); r = step(r, { answers: [0, 1] }, 2); r = step(r, { transcript: 'the research results will be published at the end of the semester' }, 3);
    r = step(r, { transcript: getQuestion('lrs-005').text }, 4);
    expect(r.activeStepId).toBe('transfer');
    const retry = step(r, { transcript: '' }, 5);
    expect(retry.activeStepId).toBe('transfer');
    expect(retry.status).toBe('awaiting_response');
    expect(step(r, { transcript: 'you should check your email' }, 6).activeStepId).toBe('remodel');
    expect(step(r, { transcript: getQuestion('lrs-009').text }, 7).activeStepId).toBe('wrapup');
  });
  it('duplicate submission and stale step are rejected; revision always grows', () => {
    let r = startRun(createRun(def, { id: 'r', ownerId: 'u', now: 0 }), 0).run;
    const a = submitStep(r, 'evidence', 'req-1', {}, [], 1);
    expect(submitStep(a.run, 'evidence', 'req-1', {}, [], 2).rejected).toBe('duplicate');
    r = continueRun(evaluateRun(a.run, def, evaluateStep, 2).run, def, 3).run;
    expect(submitStep(r, 'evidence', 'req-x', {}, [], 4).rejected).toBe('stale_step');
    expect(r.revision).toBe(4);
  });
  it('pause / resume returns to the same step; crash in evaluating re-evaluates on resume', () => {
    let r = startRun(createRun(def, { id: 'r', ownerId: 'u', now: 0 }), 0).run;
    r = step(r, {}, 1);
    const p = pauseRun(r, 2).run;
    expect(p.status).toBe('paused');
    const back = resumeRun(p, 3).run;
    expect(back.status).toBe('awaiting_response');
    expect(back.activeStepId).toBe('listen');
    const crashed = submitStep(back, 'listen', 'req-9', { answers: [0, 1] }, [], 4).run; // persisted as evaluating, then crash
    expect(crashed.status).toBe('evaluating');
    expect(continueRun(evaluateRun(crashed, def, evaluateStep, 5).run, def, 6).run.activeStepId).toBe('chunk');
  });
  it('unknown branch target falls back to the supplement step', () => {
    const bad = { ...def, steps: def.steps.map((s) => (s.id === 'evidence' ? { ...s, next: 'nowhere' } : s)) };
    let r = startRun(createRun(bad, { id: 'r', ownerId: 'u', now: 0 }), 0).run;
    r = submitStep(r, 'evidence', 'q', {}, [], 1).run;
    r = evaluateRun(r, bad, evaluateStep, 2).run;
    expect(continueRun(r, bad, 3).run.activeStepId).toBe('supplement');
  });
});

describe('Study Kit (M2 §05)', () => {
  it('no evidence → generic kit with note + lesson; same snapshot → same kit id', () => {
    const a = generateKit({ ownerId: 'u', sprintId: null, assessmentPlanId: null, evidence: { rs: [], outcomes: new Map() }, now: 1 });
    const b = generateKit({ ownerId: 'u', sprintId: null, assessmentPlanId: null, evidence: { rs: [], outcomes: new Map() }, now: 2 });
    expect(a.kit.generic).toBe(true);
    expect(a.kit.id).toBe(b.kit.id);
    expect(a.artifacts.map((x) => x.kind)).toEqual(['note', 'flashcards', 'audio_drill', 'quiz', 'lesson']);
    expect(a.lesson.title).toContain('通用练习');
    expect(a.kit.status).toBe('ready');
  });
});
