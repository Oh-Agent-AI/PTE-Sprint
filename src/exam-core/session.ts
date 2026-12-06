/**
 * Deterministic exam state machine (PRD §6, §12).
 *
 * Pure functions: every transition takes the current session + `now` (exam clock)
 * and returns the next session plus the events it produced. No LLM, no I/O.
 * The UI drives audio/recording and reports signals back (audioCompleted, submit).
 */
import { ITEM_SPECS, OFFICIAL_SPEC_VERSION } from '../exams/pte-academic/spec';
import { newId } from './ids';
import type {
  AnswerPayload, Blueprint, ExamEvent, ExamEventType, ExamMode, ExamSession, Phase, SubmittedAnswer,
} from './types';

export interface Transition {
  session: ExamSession;
  events: ExamEvent[];
  /** Set when an action was refused (e.g. assistance requested in strict mode). */
  rejected?: string;
}

export function createSession(blueprint: Blueprint, mode: ExamMode, userId: string, now: number, opts: { timeScale?: number } = {}): ExamSession {
  if (blueprint.items.length === 0) throw new Error('Blueprint has no items');
  const timeScale = opts.timeScale && opts.timeScale > 0 && opts.timeScale < 1 ? opts.timeScale : undefined;
  return {
    id: newId('ses'),
    userId,
    mode,
    blueprint,
    specVersion: OFFICIAL_SPEC_VERSION,
    status: 'in_progress',
    createdAt: now,
    startedAt: null,
    completedAt: null,
    currentIndex: 0,
    phase: 'preflight',
    phaseDeadline: null,
    phaseEnteredAt: now,
    answeringStartedAt: null,
    wfdBlockDeadline: null,
    answers: {},
    drafts: {},
    attemptIds: {},
    sequence: 0,
    anomalies: timeScale ? ['debug_time_scale'] : [],
    comparable: !timeScale,
    timeScale,
    timerExpiredFor: null,
    revision: 0,
    itemAnomalies: {},
    exposedAt: {},
  };
}

/** Identifies which item/attempt an asynchronous callback (audio end, recorder stop) belongs to. */
export interface CallbackRef { index: number; attemptId: string }

/** True when a callback was issued for an item/attempt that is no longer current (H3 stale callback). */
export function isStale(session: ExamSession, ref: CallbackRef | undefined): boolean {
  if (!ref) return false;
  return session.status !== 'in_progress' || ref.index !== session.currentIndex || session.attemptIds[ref.index] !== ref.attemptId;
}

function stale(session: ExamSession, now: number, kind: string, ref: CallbackRef): Transition {
  const tx = new Tx(session, now);
  tx.emit('callback.stale_ignored', { kind, index: ref.index, current_index: session.currentIndex, phase: session.phase }, ref.attemptId);
  return tx.done('stale');
}

function markItem(s: ExamSession, index: number, code: string) {
  const m = { ...(s.itemAnomalies ?? {}) };
  m[index] = [...(m[index] ?? []), code];
  s.itemAnomalies = m;
}

class Tx {
  events: ExamEvent[] = [];
  constructor(public s: ExamSession, public now: number) {
    this.s = structuredClone(s);
  }
  emit(type: ExamEventType, payload: Record<string, unknown> = {}, attemptId: string | null = this.currentAttempt()) {
    this.s.sequence += 1;
    this.events.push({
      event_id: newId('evt'),
      session_id: this.s.id,
      attempt_id: attemptId,
      sequence: this.s.sequence,
      type,
      occurred_at: this.now,
      monotonic_ms: this.s.startedAt == null ? 0 : this.now - this.s.startedAt,
      payload_version: 1,
      payload,
    });
  }
  currentAttempt(): string | null {
    return this.s.attemptIds[this.s.currentIndex] ?? null;
  }
  enter(phase: Phase, deadline: number | null) {
    this.s.phase = phase;
    this.s.phaseDeadline = deadline;
    this.s.phaseEnteredAt = this.now;
    if (phase === 'answering') this.s.answeringStartedAt = this.now;
    this.emit('phase.entered', { phase, index: this.s.currentIndex, deadline });
  }
  done(rejected?: string): Transition {
    return { session: this.s, events: this.events, rejected };
  }
}

function currentItem(s: ExamSession) {
  return s.blueprint.items[s.currentIndex];
}

/** Enter the first phase of the item at `s.currentIndex`. */
function beginItem(tx: Tx) {
  const s = tx.s;
  const item = currentItem(s);
  const spec = ITEM_SPECS[item.type];
  if (!s.attemptIds[s.currentIndex]) s.attemptIds[s.currentIndex] = newId('att');
  // Opening an item consumes it: the learner is exposed from the first render/playback, finished or not (M2 §08).
  if (s.exposedAt?.[s.currentIndex] == null) {
    s.exposedAt = { ...(s.exposedAt ?? {}), [s.currentIndex]: tx.now };
    tx.emit('item.exposed', { index: s.currentIndex, question_id: item.questionId, question_version: item.questionVersion, mode: s.mode, pool: s.blueprint.pool ?? 'unknown' });
  }
  s.answeringStartedAt = null;
  s.timerExpiredFor = null;
  const k = s.timeScale ?? 1;
  if (item.type === 'WFD' && s.mode === 'strict' && s.wfdBlockDeadline == null && s.blueprint.wfdBlockMs) {
    s.wfdBlockDeadline = tx.now + Math.max(15_000, s.blueprint.wfdBlockMs * k);
  }
  if (item.type === 'RA') {
    tx.enter('prepare', tx.now + (spec.prepareMs ?? 0) * k);
  } else {
    tx.enter('pre_audio', tx.now + (spec.preAudioMs ?? 0) * k);
  }
}

function answeringDeadline(s: ExamSession, now: number): number | null {
  const item = currentItem(s);
  const spec = ITEM_SPECS[item.type];
  if (item.type === 'WFD') return s.mode === 'strict' ? s.wfdBlockDeadline : null;
  return now + (spec.maxRecordMs ?? 0);
}

export interface PreflightResult { ok: boolean; reasons: string[] }

/**
 * Start the exam. Strict sessions refuse to start unless the preflight passed (device check valid, paper hash and
 * every asset verified — PRD TST-01/02). The refusal is logged; the paper stays unexposed.
 */
export function start(session: ExamSession, now: number, preflight: PreflightResult = { ok: true, reasons: [] }): Transition {
  if (session.phase !== 'preflight' && session.phase !== 'ready') {
    return { session, events: [], rejected: 'already_started' };
  }
  if (session.mode === 'strict' && !preflight.ok) {
    const tx = new Tx(session, now);
    tx.emit('exam.start_refused', { reasons: preflight.reasons }, null);
    return tx.done(`preflight_failed:${preflight.reasons.join(',')}`);
  }
  const tx = new Tx(session, now);
  tx.s.startedAt = now;
  tx.emit('exam.started', {
    mode: session.mode, blueprint_id: session.blueprint.id, spec_version: session.specVersion,
    items: session.blueprint.items.map((i) => `${i.questionId}@v${i.questionVersion}`),
  }, null);
  beginItem(tx);
  return tx.done();
}

/**
 * Advance time-driven phases whose absolute deadline has passed. Safe to call
 * repeatedly (e.g. every animation frame and on visibility change).
 */
export function tick(session: ExamSession, now: number): Transition {
  if (session.status !== 'in_progress') return { session, events: [] };
  const tx = new Tx(session, now);
  // Loop so a long background gap can pass several deadlines; each phase uses its own deadline as "now".
  for (let guard = 0; guard < 10; guard++) {
    const s = tx.s;
    // WFD block expiry: submit drafts for every remaining WFD item.
    if (s.mode === 'strict' && s.wfdBlockDeadline != null && now >= s.wfdBlockDeadline && currentItem(s)?.type === 'WFD' && s.phase !== 'completed') {
      expireWfdBlock(tx);
      continue;
    }
    if (s.phaseDeadline == null || now < s.phaseDeadline) break;
    if (s.phase === 'prepare') {
      tx.emit('timer.expired', { phase: 'prepare' });
      const at = s.phaseDeadline;
      tx.now = at;
      tx.enter('answering', answeringDeadline(s, at));
      tx.now = now;
      tx.emit('recording.started', { trigger: 'prepare_expired' });
      continue;
    }
    if (s.phase === 'pre_audio') {
      tx.now = s.phaseDeadline;
      tx.enter('stimulus', null);
      tx.emit('audio.started', {});
      tx.now = now;
      continue;
    }
    if (s.phase === 'answering' && s.timerExpiredFor !== s.currentIndex) {
      // Audio answers are stopped by the recorder, which then calls submit(endedBy: 'max_time').
      s.timerExpiredFor = s.currentIndex;
      tx.emit('timer.expired', { phase: 'answering' });
    }
    break;
  }
  return tx.done();
}

function expireWfdBlock(tx: Tx) {
  const s = tx.s;
  tx.emit('timer.expired', { phase: 'wfd_block' });
  const at = s.wfdBlockDeadline!;
  while (s.currentIndex < s.blueprint.items.length && currentItem(s).type === 'WFD') {
    if (!s.answers[s.currentIndex]) {
      if (!s.attemptIds[s.currentIndex]) s.attemptIds[s.currentIndex] = newId('att');
      recordAnswer(tx, { kind: 'text', text: s.drafts[s.currentIndex] ?? '', endedBy: 'timeout' }, at);
    }
    s.currentIndex += 1;
  }
  if (s.currentIndex >= s.blueprint.items.length) {
    complete(tx);
  } else {
    beginItem(tx);
  }
}

/**
 * Stimulus audio finished playing (a real `ended` from the player). Only this advances a strict item.
 * `ref` guards against late callbacks from an earlier item or a retried attempt.
 */
export function audioCompleted(session: ExamSession, now: number, ref?: CallbackRef): Transition {
  if (isStale(session, ref)) return stale(session, now, 'audio.ended', ref!);
  if (session.phase !== 'stimulus') return { session, events: [] };
  const tx = new Tx(session, now);
  tx.emit('audio.completed', {});
  tx.enter('answering', answeringDeadline(tx.s, now));
  if (currentItem(tx.s).type !== 'WFD') tx.emit('recording.started', { trigger: 'audio_completed' });
  return tx.done();
}

/**
 * Stimulus playback failed (`error`) or never reported its end (`watchdog`). The audio plays once, so the item is
 * not replayed in strict mode: the learner may still answer, but the item is flagged AUDIO_INVALID and excluded
 * from baseline/retest evidence. `cancelled` is not a failure and never advances anything.
 */
export function audioFailed(session: ExamSession, now: number, reason: 'error' | 'watchdog', ref?: CallbackRef): Transition {
  if (isStale(session, ref)) return stale(session, now, `audio.${reason}`, ref!);
  if (session.phase !== 'stimulus') return { session, events: [] };
  const tx = new Tx(session, now);
  const idx = tx.s.currentIndex;
  tx.emit('audio.failed', { reason, index: idx });
  markItem(tx.s, idx, `audio_${reason}`);
  tx.enter('answering', answeringDeadline(tx.s, now));
  if (currentItem(tx.s).type !== 'WFD') tx.emit('recording.started', { trigger: `audio_${reason}` });
  return tx.done();
}

/** Persist in-progress text so an interruption or block timeout keeps the learner's work. */
export function saveDraft(session: ExamSession, text: string): ExamSession {
  if (session.phase !== 'answering' || session.answers[session.currentIndex]) return session;
  return { ...session, drafts: { ...session.drafts, [session.currentIndex]: text } };
}

function recordAnswer(tx: Tx, answer: AnswerPayload, at: number, assistance: string[] = []) {
  const s = tx.s;
  const item = currentItem(s);
  const attemptId = s.attemptIds[s.currentIndex];
  const submitted: SubmittedAnswer = {
    attempt_id: attemptId,
    itemIndex: s.currentIndex,
    questionId: item.questionId,
    type: item.type,
    answer,
    submittedAt: at,
    answeringMs: s.answeringStartedAt == null ? 0 : Math.max(0, at - s.answeringStartedAt),
    assistance: s.mode === 'strict' ? [] : assistance,
  };
  s.answers[s.currentIndex] = submitted;
  if (answer.kind === 'audio') tx.emit('recording.stopped', { ended_by: answer.endedBy, duration_ms: answer.durationMs }, attemptId);
  tx.emit('answer.submitted', { index: s.currentIndex, kind: answer.kind, ended_by: answer.endedBy }, attemptId);
}

/**
 * Submit the answer for the current item. Idempotent: a second submit for the
 * same item (double click, timeout racing Next, recorder end racing timer) is ignored.
 */
export function submit(session: ExamSession, itemIndex: number, answer: AnswerPayload, now: number, assistance: string[] = [], attemptId?: string): Transition {
  if (attemptId && session.attemptIds[itemIndex] !== attemptId) {
    // A recorder from a previous attempt (practice retry) or a dead session finished late: never let it submit.
    return stale(session, now, 'recorder.stop', { index: itemIndex, attemptId });
  }
  if (session.answers[itemIndex] || itemIndex !== session.currentIndex) {
    const tx = new Tx(session, now);
    tx.emit('answer.duplicate_ignored', { index: itemIndex }, session.attemptIds[itemIndex] ?? null);
    return tx.done('duplicate');
  }
  const allowed: Phase[] = ['answering', 'prepare', 'pre_audio', 'stimulus'];
  if (!allowed.includes(session.phase)) return { session, events: [], rejected: `invalid_phase:${session.phase}` };
  const tx = new Tx(session, now);
  if (answer.kind === 'audio' && answer.endedBy === 'device_error') {
    tx.s.anomalies.push(`device_error@${itemIndex}`);
    markItem(tx.s, itemIndex, 'recording_failed');
    tx.emit('recording.failed', { index: itemIndex });
  } else if (answer.kind === 'audio' && (answer.endedBy === 'no_audio' || !answer.recordingId)) {
    markItem(tx.s, itemIndex, 'recording_missing');
  }
  recordAnswer(tx, answer, now, assistance);
  tx.enter('submitted', null);
  return tx.done();
}

/** Move to the next item after submission (the learner's "Next"). Idempotent. */
export function next(session: ExamSession, now: number): Transition {
  if (session.phase !== 'submitted') return { session, events: [], rejected: 'not_submitted' };
  const tx = new Tx(session, now);
  tx.s.currentIndex += 1;
  if (tx.s.currentIndex >= tx.s.blueprint.items.length) {
    complete(tx);
  } else {
    beginItem(tx);
  }
  return tx.done();
}

function complete(tx: Tx) {
  tx.s.phase = 'completed';
  tx.s.phaseDeadline = null;
  tx.s.status = tx.s.status === 'interrupted' ? 'interrupted' : 'completed';
  tx.s.completedAt = tx.now;
  tx.s.currentIndex = Math.min(tx.s.currentIndex, tx.s.blueprint.items.length - 1);
  tx.emit('exam.completed', { answered: Object.keys(tx.s.answers).length, comparable: tx.s.comparable }, null);
}

/**
 * Learner leaves before the end (practice "退出", or explicitly ending a strict session).
 * Submitted answers are kept and will be scored; the unfinished current item is dropped (no answer is fabricated).
 * Strict sessions ended early are not comparable.
 */
export function abandon(session: ExamSession, now: number): Transition {
  if (session.status !== 'in_progress') return { session, events: [], rejected: 'not_in_progress' };
  const tx = new Tx(session, now);
  tx.s.status = 'abandoned';
  tx.s.phase = 'completed';
  tx.s.phaseDeadline = null;
  tx.s.completedAt = now;
  if (tx.s.mode === 'strict') { tx.s.comparable = false; tx.s.anomalies.push(`abandoned@${tx.s.currentIndex}`); }
  tx.emit('exam.completed', { answered: Object.keys(tx.s.answers).length, abandoned: true, comparable: tx.s.comparable }, null);
  return tx.done();
}

export function windowVisibility(session: ExamSession, hidden: boolean, now: number): Transition {
  if (session.status !== 'in_progress' || session.startedAt == null) return { session, events: [] };
  const tx = new Tx(session, now);
  tx.emit(hidden ? 'window.hidden' : 'window.visible', { phase: session.phase });
  if (hidden && session.mode === 'strict') tx.s.anomalies.push(`window_hidden@${session.currentIndex}`);
  return tx.done();
}

/**
 * Restore a session after reload/crash. The clock is never reset. Strict mode:
 * any audio item that was mid-stimulus or mid-recording cannot be replayed and is
 * submitted as interrupted; the session is marked non-comparable. Typed drafts are kept.
 */
export function resume(session: ExamSession, now: number): Transition {
  if (session.status !== 'in_progress' || session.startedAt == null) return { session, events: [] };
  const tx = new Tx(session, now);
  const s = tx.s;
  tx.emit('session.resumed', { phase: s.phase, index: s.currentIndex });
  const item = currentItem(s);
  const lostAudio = item.type !== 'WFD' && (s.phase === 'stimulus' || s.phase === 'answering');
  const lostStimulus = item.type === 'WFD' && s.phase === 'stimulus';
  if (s.mode === 'strict') {
    if (lostAudio || lostStimulus) {
      s.comparable = false;
      s.anomalies.push(`interrupted@${s.currentIndex}`);
      markItem(s, s.currentIndex, 'interrupted');
      tx.emit('exam.interrupted', { index: s.currentIndex, phase: s.phase });
      if (!s.answers[s.currentIndex]) {
        const answer: AnswerPayload = item.type === 'WFD'
          ? { kind: 'text', text: s.drafts[s.currentIndex] ?? '', endedBy: 'timeout' }
          : { kind: 'audio', recordingId: null, durationMs: 0, endedBy: 'device_error' };
        recordAnswer(tx, answer, now);
      }
      tx.enter('submitted', null);
    }
  } else if (lostAudio || lostStimulus) {
    // Practice: simply restart the current item.
    beginItem(tx);
  }
  const ticked = tick(s, now);
  return { session: ticked.session, events: [...tx.events, ...ticked.events] };
}

// ---- Practice-only assistance (PRD §5). Strict mode refuses these. ----

export function skipPrepare(session: ExamSession, now: number): Transition {
  if (session.mode === 'strict') return { session, events: [], rejected: 'strict_mode' };
  if (session.phase !== 'prepare' && session.phase !== 'pre_audio') return { session, events: [] };
  return tick({ ...session, phaseDeadline: now }, now);
}

export function retryItem(session: ExamSession, now: number): Transition {
  if (session.mode === 'strict') return { session, events: [], rejected: 'strict_mode' };
  const tx = new Tx(session, now);
  const idx = tx.s.currentIndex;
  delete tx.s.answers[idx];
  delete tx.s.drafts[idx];
  delete tx.s.attemptIds[idx];
  beginItem(tx);
  return tx.done();
}

export function remainingMs(session: ExamSession, now: number): number | null {
  if (session.phaseDeadline == null) return null;
  return Math.max(0, session.phaseDeadline - now);
}
