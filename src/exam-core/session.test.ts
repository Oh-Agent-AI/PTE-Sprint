import { describe, expect, it } from 'vitest';
import * as rt from './session';
import type { Blueprint, ExamSession } from './types';

const bp = (types: ('RA' | 'RS' | 'WFD')[], wfdBlockMs?: number): Blueprint => ({
  id: 'bp', title: 't', kind: 'mini_mock', wfdBlockMs,
  items: types.map((t, i) => ({ index: i, questionId: { RA: 'ra-001', RS: 'rs-001', WFD: 'wfd-001' }[t], questionVersion: 1, type: t })),
});
const T0 = 1_000_000;

function run(s: ExamSession, f: (s: ExamSession) => rt.Transition) { return f(s).session; }

describe('exam session state machine', () => {
  it('RA: prepare → answering on absolute deadline, then submit + next', () => {
    let s = rt.createSession(bp(['RA', 'RS']), 'strict', 'u', T0);
    s = run(s, (x) => rt.start(x, T0));
    expect(s.phase).toBe('prepare');
    expect(s.phaseDeadline).toBe(T0 + 35_000);
    s = run(s, (x) => rt.tick(x, T0 + 34_999));
    expect(s.phase).toBe('prepare');
    s = run(s, (x) => rt.tick(x, T0 + 35_000));
    expect(s.phase).toBe('answering');
    expect(s.phaseDeadline).toBe(T0 + 75_000);
    s = run(s, (x) => rt.submit(x, 0, { kind: 'audio', recordingId: 'r1', durationMs: 10_000, endedBy: 'silence' }, T0 + 45_000));
    expect(s.phase).toBe('submitted');
    expect(s.answers[0].answeringMs).toBe(10_000);
    s = run(s, (x) => rt.next(x, T0 + 46_000));
    expect(s.currentIndex).toBe(1);
    expect(s.phase).toBe('pre_audio');
  });

  it('background gap: deadline anchored to absolute time, timers are never reset', () => {
    let s = rt.createSession(bp(['RA']), 'strict', 'u', T0);
    s = run(s, (x) => rt.start(x, T0));
    // Tab hidden for 60s: prepare expired at T0+35s, answering deadline stays T0+75s (not now+40s).
    s = run(s, (x) => rt.tick(x, T0 + 60_000));
    expect(s.phase).toBe('answering');
    expect(s.phaseDeadline).toBe(T0 + 75_000);
    expect(s.answeringStartedAt).toBe(T0 + 35_000);
  });

  it('submit is idempotent (double click / timeout racing Next)', () => {
    let s = rt.createSession(bp(['WFD', 'WFD'], 120_000), 'strict', 'u', T0);
    s = run(s, (x) => rt.start(x, T0));
    s = run(s, (x) => rt.tick(x, T0 + 7_000));
    s = run(s, (x) => rt.audioCompleted(x, T0 + 10_000));
    const a = rt.submit(s, 0, { kind: 'text', text: 'hello', endedBy: 'user' }, T0 + 20_000);
    const b = rt.submit(a.session, 0, { kind: 'text', text: 'different', endedBy: 'timeout' }, T0 + 20_001);
    expect(b.rejected).toBe('duplicate');
    expect(b.session.answers[0].answer).toEqual({ kind: 'text', text: 'hello', endedBy: 'user' });
    expect(Object.keys(b.session.answers)).toHaveLength(1);
    const n1 = rt.next(b.session, T0 + 21_000);
    const n2 = rt.next(n1.session, T0 + 21_001);
    expect(n1.session.currentIndex).toBe(1);
    expect(n2.rejected).toBe('not_submitted');
    expect(n2.session.currentIndex).toBe(1);
  });

  it('WFD block timeout submits drafts and completes the exam', () => {
    let s = rt.createSession(bp(['WFD', 'WFD'], 120_000), 'strict', 'u', T0);
    s = run(s, (x) => rt.start(x, T0));
    expect(s.wfdBlockDeadline).toBe(T0 + 120_000);
    s = run(s, (x) => rt.tick(x, T0 + 7_000));
    s = run(s, (x) => rt.audioCompleted(x, T0 + 10_000));
    s = rt.saveDraft(s, 'the library will');
    s = run(s, (x) => rt.tick(x, T0 + 120_000));
    expect(s.phase).toBe('completed');
    expect(s.answers[0].answer).toEqual({ kind: 'text', text: 'the library will', endedBy: 'timeout' });
    expect(s.answers[1].answer).toEqual({ kind: 'text', text: '', endedBy: 'timeout' });
  });

  it('strict mode refuses practice assistance', () => {
    let s = rt.createSession(bp(['RA']), 'strict', 'u', T0);
    s = run(s, (x) => rt.start(x, T0));
    expect(rt.skipPrepare(s, T0 + 1).rejected).toBe('strict_mode');
    expect(rt.retryItem(s, T0 + 1).rejected).toBe('strict_mode');
  });

  it('practice mode allows skip and retry, recording assistance', () => {
    let s = rt.createSession(bp(['RA']), 'practice', 'u', T0);
    s = run(s, (x) => rt.start(x, T0));
    s = run(s, (x) => rt.skipPrepare(x, T0 + 2_000));
    expect(s.phase).toBe('answering');
    s = run(s, (x) => rt.submit(x, 0, { kind: 'audio', recordingId: 'r', durationMs: 5_000, endedBy: 'user' }, T0 + 8_000, ['skip_prepare']));
    expect(s.answers[0].assistance).toEqual(['skip_prepare']);
    const firstAttempt = s.answers[0].attempt_id;
    s = run(s, (x) => rt.retryItem(x, T0 + 9_000));
    expect(s.answers[0]).toBeUndefined();
    expect(s.attemptIds[0]).not.toBe(firstAttempt);
  });

  it('crash during strict RS recording: marks interrupted + non-comparable, no replay', () => {
    let s = rt.createSession(bp(['RS', 'WFD']), 'strict', 'u', T0);
    s = run(s, (x) => rt.start(x, T0));
    s = run(s, (x) => rt.tick(x, T0 + 3_000));
    s = run(s, (x) => rt.audioCompleted(x, T0 + 6_000));
    expect(s.phase).toBe('answering');
    const r = rt.resume(s, T0 + 30_000);
    expect(r.session.comparable).toBe(false);
    expect(r.session.phase).toBe('submitted');
    expect(r.session.answers[0].answer).toMatchObject({ kind: 'audio', recordingId: null, endedBy: 'device_error' });
    expect(r.events.map((e) => e.type)).toContain('exam.interrupted');
  });

  it('crash during WFD typing keeps the draft and the original block deadline', () => {
    let s = rt.createSession(bp(['WFD'], 60_000), 'strict', 'u', T0);
    s = run(s, (x) => rt.start(x, T0));
    s = run(s, (x) => rt.tick(x, T0 + 7_000));
    s = run(s, (x) => rt.audioCompleted(x, T0 + 10_000));
    s = rt.saveDraft(s, 'the library');
    const r = rt.resume(s, T0 + 20_000);
    expect(r.session.phase).toBe('answering');
    expect(r.session.comparable).toBe(true);
    expect(r.session.drafts[0]).toBe('the library');
    expect(r.session.wfdBlockDeadline).toBe(T0 + 60_000);
  });

  it('events are strictly sequenced', () => {
    let s = rt.createSession(bp(['RS']), 'strict', 'u', T0);
    const all = [];
    for (const f of [
      (x: ExamSession) => rt.start(x, T0),
      (x: ExamSession) => rt.tick(x, T0 + 3_000),
      (x: ExamSession) => rt.audioCompleted(x, T0 + 6_000),
      (x: ExamSession) => rt.submit(x, 0, { kind: 'audio', recordingId: 'r', durationMs: 4000, endedBy: 'silence' }, T0 + 12_000),
      (x: ExamSession) => rt.next(x, T0 + 13_000),
    ]) { const t = f(s); all.push(...t.events); s = t.session; }
    expect(all.map((e) => e.sequence)).toEqual(all.map((_, i) => i + 1));
    expect(s.status).toBe('completed');
    expect(all.at(-1)!.type).toBe('exam.completed');
  });
});

describe('debug time scale', () => {
  it('shortens waiting phases only and marks the session non-comparable', () => {
    let s = rt.createSession(bp(['RA']), 'strict', 'u', T0, { timeScale: 0.1 });
    expect(s.comparable).toBe(false);
    s = rt.start(s, T0).session;
    expect(s.phaseDeadline).toBe(T0 + 3_500);
    s = rt.tick(s, T0 + 3_500).session;
    expect(s.phase).toBe('answering');
    expect(s.phaseDeadline).toBe(T0 + 3_500 + 40_000); // answer window untouched
  });
  it('ignores invalid scales', () => {
    expect(rt.createSession(bp(['RA']), 'strict', 'u', T0, { timeScale: 5 }).comparable).toBe(true);
  });
});

describe('abandon', () => {
  it('keeps submitted answers, drops the unfinished item, and is not resumable', () => {
    let s = rt.createSession(bp(['WFD', 'WFD']), 'practice', 'u', T0);
    s = rt.start(s, T0).session;
    s = rt.tick(s, T0 + 7_000).session;
    s = rt.audioCompleted(s, T0 + 9_000).session;
    s = rt.submit(s, 0, { kind: 'text', text: 'abc', endedBy: 'user' }, T0 + 12_000).session;
    s = rt.next(s, T0 + 13_000).session;
    const a = rt.abandon(s, T0 + 14_000);
    expect(a.session.status).toBe('abandoned');
    expect(Object.keys(a.session.answers)).toEqual(['0']);
    expect(rt.resume(a.session, T0 + 20_000).events).toHaveLength(0);
    expect(rt.abandon(a.session, T0 + 15_000).rejected).toBe('not_in_progress');
  });
  it('strict early exit is not comparable', () => {
    let s = rt.createSession(bp(['RA']), 'strict', 'u', T0);
    s = rt.start(s, T0).session;
    expect(rt.abandon(s, T0 + 1_000).session.comparable).toBe(false);
  });
});

describe('H3 audio anomalies and stale callbacks', () => {
  const rsStim = () => {
    let s = rt.createSession(bp(['RS', 'RS']), 'strict', 'u', T0);
    s = run(s, (x) => rt.start(x, T0));
    s = run(s, (x) => rt.tick(x, T0 + 3_000));
    expect(s.phase).toBe('stimulus');
    return s;
  };
  it('error/watchdog does not count as a normal end: item flagged, recording window opened, logged', () => {
    const s0 = rsStim();
    const tr = rt.audioFailed(s0, T0 + 9_000, 'watchdog', { index: 0, attemptId: s0.attemptIds[0] });
    expect(tr.session.phase).toBe('answering');
    expect(tr.session.itemAnomalies?.[0]).toEqual(['audio_watchdog']);
    expect(tr.events.map((e) => e.type)).toContain('audio.failed');
    expect(tr.events.map((e) => e.type)).not.toContain('audio.completed');
  });
  it('a late audio.ended from a previous item cannot advance the current item', () => {
    let s = rsStim();
    const ref0 = { index: 0, attemptId: s.attemptIds[0] };
    s = run(s, (x) => rt.audioCompleted(x, T0 + 6_000, ref0));
    s = run(s, (x) => rt.submit(x, 0, { kind: 'audio', recordingId: 'r', durationMs: 3000, endedBy: 'silence' }, T0 + 9_000));
    s = run(s, (x) => rt.next(x, T0 + 9_500));
    s = run(s, (x) => rt.tick(x, T0 + 12_500));
    expect(s.phase).toBe('stimulus');
    const late = rt.audioCompleted(s, T0 + 12_600, ref0);
    expect(late.rejected).toBe('stale');
    expect(late.session.phase).toBe('stimulus');
    expect(late.events[0].type).toBe('callback.stale_ignored');
  });
  it('a recorder from an earlier practice attempt cannot submit after retry', () => {
    let s = rt.createSession(bp(['RS']), 'practice', 'u', T0);
    s = run(s, (x) => rt.start(x, T0));
    s = run(s, (x) => rt.tick(x, T0 + 3_000));
    s = run(s, (x) => rt.audioCompleted(x, T0 + 6_000));
    const oldAttempt = s.attemptIds[0];
    s = run(s, (x) => rt.submit(x, 0, { kind: 'audio', recordingId: 'r', durationMs: 3000, endedBy: 'silence' }, T0 + 9_000));
    s = run(s, (x) => rt.retryItem(x, T0 + 9_500));
    s = run(s, (x) => rt.tick(x, T0 + 12_500));
    s = run(s, (x) => rt.audioCompleted(x, T0 + 15_000));
    const late = rt.submit(s, 0, { kind: 'audio', recordingId: 'old', durationMs: 3000, endedBy: 'silence' }, T0 + 15_100, [], oldAttempt);
    expect(late.rejected).toBe('stale');
    expect(late.session.answers[0]).toBeUndefined();
  });
  it('device error submit flags the item and emits recording.failed', () => {
    let s = rsStim();
    s = run(s, (x) => rt.audioCompleted(x, T0 + 6_000));
    const tr = rt.submit(s, 0, { kind: 'audio', recordingId: null, durationMs: 100, endedBy: 'device_error' }, T0 + 7_000);
    expect(tr.session.itemAnomalies?.[0]).toEqual(['recording_failed']);
    expect(tr.events.map((e) => e.type)).toContain('recording.failed');
  });
  it('strict start is refused when preflight fails, and nothing is exposed', () => {
    const s = rt.createSession(bp(['RS']), 'strict', 'u', T0);
    const tr = rt.start(s, T0, { ok: false, reasons: ['device_check_missing'] });
    expect(tr.rejected).toBe('preflight_failed:device_check_missing');
    expect(tr.session.startedAt).toBeNull();
    expect(tr.session.exposedAt).toEqual({});
    expect(tr.events[0].type).toBe('exam.start_refused');
  });
  it('opening an item records exposure once, even if never answered', () => {
    let s = rt.createSession(bp(['RS', 'WFD'], 60_000), 'strict', 'u', T0);
    const tr = rt.start(s, T0);
    expect(tr.events.filter((e) => e.type === 'item.exposed')).toHaveLength(1);
    s = rt.abandon(tr.session, T0 + 1000).session;
    expect(Object.keys(s.exposedAt!)).toEqual(['0']);
  });
});
