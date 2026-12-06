/** M2 RS vertical slice at service level (fake IndexedDB, virtual learner). Covers E01/E03/E04/E05/E11 logic. */
import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import { db } from '../storage/db';
import * as rt from '../exam-core/session';
import type { ExamSession } from '../exam-core/types';
import { __setSpokenEvidence, exposureIndex, exposureRecords, latestSprintOutcome, scoreSession } from './services';
import { buildBlueprint } from './blueprints';
import { confirmSprint, continueLesson, discardCandidate, ensureStudyKit, getRun, kitArtifacts, makeCoach, proposeRsSprint, recoverLesson, saveCandidate, startLesson, submitLessonStep } from './study';
import { getQuestion } from '../exams/pte-academic/bank';
import { sealCandidate, type Goal } from '../sprint/engine';
import type { AssessmentPlan } from '../sprint/assessment';
import { evaluateSprintStatus } from '../sprint/engine';
import { submitStep } from '../learning/lesson';

const goal: Goal = { overall: 65, speaking: 65, writing: 65, reading: 65, listening: 65, examDate: null, dailyMinutes: 25, restDays: [], timezone: 'UTC' };
const good = { durationMs: 5000, onsetMs: 600, voicedRatio: 0.8, longPauses: 0, peakLevel: 0.4, speechLevel: 0.1 };
let drop = 5; // virtual learner drops the last N words (sentence ending)
__setSpokenEvidence(async (ans) => {
  const w = getQuestion(ans.questionId).text.replace(/[.,]/g, '').split(' ');
  const said = w.slice(0, Math.max(1, w.length - drop)).join(' ');
  return { audio: good, transcript: { text: said, source: 'speech_recognition', engine: 'test', wordConfidences: said.split(' ').map(() => 0.95) } };
});

let clock = 2_000_000;
async function commit(cur: ExamSession, tr: rt.Transition) {
  const idx = Object.keys(tr.session.exposedAt ?? {}).map(Number).filter((i) => cur.exposedAt?.[i] == null);
  return db.commitTransition({ session: tr.session, events: tr.events, expectedRevision: cur.revision ?? 0, holder: 'w', exposures: exposureRecords(tr.session, idx, tr.session.sequence) });
}
async function strictRs(planId: string, role: 'baseline' | 'retest', n = 3) {
  const { blueprint } = buildBlueprint({ kind: role === 'baseline' ? 'baseline' : 'retest', counts: { RS: n }, exposure: await exposureIndex(), requireUnseen: true, pool: 'assessment', band: 'rs-12-16', assessment: { planId, role, targetSkill: 'speaking.content' } });
  let s = rt.createSession(blueprint, 'strict', 'u', clock);
  await db.createSession(s); s = (await db.getSession(s.id))!;
  s = await commit(s, rt.start(s, clock));
  for (let i = 0; i < n; i++) {
    clock += 3000; s = await commit(s, rt.tick(s, clock));
    clock += 4000; s = await commit(s, rt.audioCompleted(s, clock));
    const rec = `rec-${s.id}-${i}`;
    await db.saveRecording(rec, new Blob([new Uint8Array([1])]), { sessionId: s.id, attemptId: s.attemptIds[i], mime: 'audio/webm', createdAt: clock });
    clock += 5000; s = await commit(s, rt.submit(s, i, { kind: 'audio', recordingId: rec, durationMs: 5000, endedBy: 'silence' }, clock));
    clock += 500; s = await commit(s, rt.next(s, clock));
  }
  await scoreSession(s);
  return s;
}

describe('M2 RS loop: baseline → evidence → kit → lesson → unseen strict retest → review → confirm next', () => {
  beforeEach(async () => { await db.wipe(); });

  it('full loop', async () => {
    // 0. E01: no evidence → generic kit available immediately.
    const generic = await ensureStudyKit({ ownerId: 'u', sprintId: null, planId: null });
    expect(generic.generic).toBe(true);

    // 1. Propose RS sprint (no baseline yet) → baseline task scheduled; confirm with the hash the learner saw.
    const c1 = await proposeRsSprint({ goal, current: null, now: Date.now() });
    expect(c1.sprint.tasks[0].kind).toBe('baseline');
    await saveCandidate(c1);
    const rWrong = await confirmSprint(c1.sprint.id, 'bogus', 'req-a');
    expect(rWrong.reasonCode).toBe('HASH_MISMATCH');
    const r1 = await confirmSprint(c1.sprint.id, c1.sprint.candidateHash!, 'req-b');
    expect(r1.status).toBe('ok');
    expect(await confirmSprint(c1.sprint.id, c1.sprint.candidateHash!, 'req-b')).toEqual(r1); // double click = same receipt
    expect((await confirmSprint(c1.sprint.id, c1.sprint.candidateHash!, 'req-c')).reasonCode).toBe('NOT_DRAFT');
    const planId = c1.sprint.assessmentPlanId!;
    expect((await db.getRow<AssessmentPlan>('plans', planId))!.status).toBe('active');

    // 2. Strict RS baseline (learner drops sentence endings).
    drop = 5;
    await strictRs(planId, 'baseline');
    // 3. Evidence → personal kit (observation about sentence endings), lesson artifact present.
    const kit = await ensureStudyKit({ ownerId: 'u', sprintId: c1.sprint.id, planId });
    const again = await ensureStudyKit({ ownerId: 'u', sprintId: c1.sprint.id, planId });
    expect(again.id).toBe(kit.id);
    expect(kit.generic).toBe(false);
    expect(kit.observation).toContain('句尾意群');
    expect((await kitArtifacts(kit.id)).map((a) => a.kind)).toContain('lesson');

    // 4. Lesson: listen branch (errors → weak form), chunk, fade, transfer; crash mid-step and resume.
    let run = await startLesson({ ownerId: 'u', definitionId: 'lesson-rs-chunk-ending', kitId: kit.id, sprintId: c1.sprint.id });
    const go = async (resp: Record<string, unknown>, id: string) => { run = await submitLessonStep(run, resp, [], id); run = await continueLesson(run); };
    await go({}, 's1');
    await go({ answers: [1, 1] }, 's2');
    expect(run.activeStepId).toBe('weakform');
    await go({ text: 'at the end of the month' }, 's3');
    expect(run.activeStepId).toBe('chunk');
    // Crash after the submission was persisted but before evaluation.
    const crashed = submitStep(run, 'chunk', 's4', { transcript: getQuestion('lrs-001').text }, [], Date.now()).run;
    await db.putIfRevision('lessonRuns', crashed, run.revision);
    const resumed = await startLesson({ ownerId: 'u', definitionId: 'lesson-rs-chunk-ending', kitId: kit.id, sprintId: c1.sprint.id });
    expect(resumed.id).toBe(run.id);
    expect(resumed.status).toBe('evaluating');
    run = await continueLesson(await recoverLesson(resumed));
    expect(run.activeStepId).toBe('fade');
    await go({ transcript: getQuestion('lrs-005').text }, 's5');
    await go({ transcript: getQuestion('lrs-009').text }, 's6');
    expect(run.activeStepId).toBe('wrapup');
    await go({ selfRating: 2 }, 's7');
    await go({}, 's8');
    expect(run.status).toBe('completed');
    // Learning-pool exposure recorded; never touches assessment-pool status.
    expect((await db.listExposures()).filter((x) => x.channel === 'lesson').every((x) => x.pool === 'learning')).toBe(true);

    // 5. Unseen strict retest (learner now completes sentences).
    drop = 0;
    const retest = await strictRs(planId, 'retest');
    const baseFamilies = new Set((await db.listSessions()).filter((s) => s.blueprint.assessment?.role === 'baseline').flatMap((s) => Object.values(s.answers).map((a) => getQuestion(a.questionId).familyId)));
    expect(Object.values(retest.answers).every((a) => !baseFamilies.has(getQuestion(a.questionId).familyId))).toBe(true);
    const out = (await latestSprintOutcome(planId))!;
    expect(out.improvementStatus).toBe('met_and_improved');
    expect(out.retest.valid).toBe(3);

    // 6. Sprint status comes from the outcome projection.
    const sprint = (await db.listSprints()).find((s) => s.id === c1.sprint.id)!;
    const stageDone = { ...sprint, tasks: sprint.tasks.map((t) => (t.kind === 'stage_test' ? { ...t, status: 'done' as const } : t)) };
    expect(evaluateSprintStatus(stageDone, new Date(), null)).toBe('assessing');
    expect(evaluateSprintStatus(stageDone, new Date(), out)).toBe('reviewing');

    // 7. Coach proposes next round (candidate only) → learner confirms with a client token.
    const coach = makeCoach({ ownerId: 'u', workspaceId: 'ws', strictExamActive: () => false, goal: () => goal, sprint: () => sprint });
    coach.open({ page: 'today', evidenceIds: [] }, ['propose_next_sprint', 'get_verified_outcome', 'create_lesson']);
    const prop = await coach.call({ tool: 'propose_next_sprint', requestId: 'cp1', args: {} });
    expect(prop.status).toBe('saved');
    const cand = prop.data as { candidateId: string; hash: string; rationale: string[] };
    expect(cand.rationale[0]).toContain('达标且改善');
    expect((await coach.call({ tool: 'apply_sprint_update', requestId: 'ca1', args: cand }, { fromModel: true })).error).toBe('MODEL_CANNOT_APPLY');
    const tok = coach.issueConfirmToken(cand.hash);
    const applied = await coach.call({ tool: 'apply_sprint_update', requestId: 'ca2', args: { ...cand, requestId: 'x' }, confirmToken: tok });
    expect(applied.status).toBe('saved');
    const sprints = await db.listSprints();
    expect(sprints.find((s) => s.id === cand.candidateId)!.status).toBe('active');
    expect(sprints.find((s) => s.id === c1.sprint.id)!.status).toBe('cancelled'); // history kept, not deleted
    // Next round's baseline = this round's retest refs (frozen).
    const nextPlan = (await db.getRow<AssessmentPlan>('plans', sprints.find((s) => s.id === cand.candidateId)!.assessmentPlanId!))!;
    expect(nextPlan.baselineRefs).toHaveLength(3);
  });

  it('E11 candidate rules: expired, stale base, discarded', async () => {
    const c = await proposeRsSprint({ goal, current: null, now: Date.now() });
    const expired = sealCandidate({ ...c.sprint }, Date.now() - 10 * 86_400_000, 1000);
    await db.saveSprint(expired);
    expect((await confirmSprint(expired.id, expired.candidateHash!, 'e1')).reasonCode).toBe('EXPIRED');
    const c2 = await proposeRsSprint({ goal, current: null, now: Date.now() });
    await saveCandidate(c2);
    const c3 = await proposeRsSprint({ goal, current: null, now: Date.now() });
    await saveCandidate(c3);
    expect((await confirmSprint(c2.sprint.id, c2.sprint.candidateHash!, 'e2')).status).toBe('ok');
    expect((await confirmSprint(c3.sprint.id, c3.sprint.candidateHash!, 'e3')).reasonCode).toBe('STALE_BASE'); // built on an older plan version
    const c4 = await proposeRsSprint({ goal, current: (await db.listSprints()).find((s) => s.status === 'active')!, now: Date.now() });
    await saveCandidate(c4);
    await discardCandidate(c4.sprint.id);
    expect((await confirmSprint(c4.sprint.id, c4.sprint.candidateHash!, 'e4')).reasonCode).toBe('NOT_DRAFT');
  });

  it('E07 coach refused while a strict exam runs', async () => {
    let strict = false;
    const coach = makeCoach({ ownerId: 'u', workspaceId: 'ws', strictExamActive: () => strict, goal: () => goal, sprint: () => null });
    coach.open({ page: 'kit', evidenceIds: [] }, ['create_lesson']);
    strict = true;
    expect((await coach.call({ tool: 'create_lesson', requestId: 'z', args: {} })).error).toBe('STRICT_EXAM_ACTIVE');
    expect(await getRun('nope')).toBeUndefined();
  });
});
