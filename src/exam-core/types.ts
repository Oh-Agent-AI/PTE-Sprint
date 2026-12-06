import type { ItemType } from '../exams/pte-academic/spec';

export type ExamMode = 'strict' | 'practice';
export type TestKind = 'diagnostic' | 'type_timed' | 'mini_mock' | 'retest' | 'practice' | 'baseline';

/** Why a session exists in an assessment plan (M2 §09). Set when the paper is assembled; frozen afterwards. */
export interface AssessmentTag {
  planId?: string;
  /** Review item this independent retest targets (H1: a retest counts only for its explicit target). */
  targetReviewId?: string;
  targetSkill?: string;
  role: 'baseline' | 'retest' | 'supplement';
}

export type Phase =
  | 'preflight'
  | 'ready'
  | 'question_intro'
  | 'prepare'      // RA reading time
  | 'pre_audio'    // countdown before stimulus
  | 'stimulus'     // audio playing
  | 'answering'    // recording / typing
  | 'submitted'
  | 'completed';

export type SessionStatus = 'in_progress' | 'completed' | 'interrupted' | 'abandoned';

export interface BlueprintItem {
  index: number;
  questionId: string;
  questionVersion: number;
  type: ItemType;
}

export interface Blueprint {
  id: string;
  title: string;
  kind: TestKind;
  items: BlueprintItem[];
  /** Absolute time budget for the WFD block, if any (ms). */
  wfdBlockMs?: number;
  /** Question bank version the paper was drawn from (frozen with the session). */
  bankVersion?: string;
  /** Pool the paper was drawn from. */
  pool?: 'assessment' | 'learning';
  /** Hash over item ids + versions + asset hashes, checked before start (paper lock). */
  paperHash?: string;
  assessment?: AssessmentTag;
}

export type AnswerPayload =
  | { kind: 'audio'; recordingId: string | null; durationMs: number; endedBy: 'silence' | 'max_time' | 'user' | 'no_audio' | 'device_error'; liveTranscript?: string }
  | { kind: 'text'; text: string; endedBy: 'user' | 'timeout' };

export interface ExamEvent {
  event_id: string;
  session_id: string;
  attempt_id: string | null;
  sequence: number;
  type: ExamEventType;
  occurred_at: number;      // epoch ms (exam clock)
  monotonic_ms: number;     // ms since session start on exam clock
  payload_version: 1;
  payload: Record<string, unknown>;
}

export type ExamEventType =
  | 'exam.started'
  | 'phase.entered'
  | 'audio.started'
  | 'audio.completed'
  | 'recording.started'
  | 'recording.stopped'
  | 'timer.expired'
  | 'answer.submitted'
  | 'answer.duplicate_ignored'
  | 'window.hidden'
  | 'window.visible'
  | 'session.resumed'
  | 'exam.interrupted'
  | 'exam.completed'
  | 'item.exposed'
  | 'audio.failed'
  | 'recording.failed'
  | 'callback.stale_ignored'
  | 'exam.start_refused';

export interface SubmittedAnswer {
  attempt_id: string;
  itemIndex: number;
  questionId: string;
  type: ItemType;
  answer: AnswerPayload;
  submittedAt: number;
  /** How long the learner spent in the answering phase. */
  answeringMs: number;
  /** Practice-mode assistance used for this attempt (always empty in strict mode). */
  assistance: string[];
}

export interface ExamSession {
  id: string;
  userId: string;
  mode: ExamMode;
  blueprint: Blueprint;
  specVersion: string;
  status: SessionStatus;
  createdAt: number;
  startedAt: number | null;
  completedAt: number | null;
  currentIndex: number;
  phase: Phase;
  /** Absolute deadline (epoch ms) for the current phase, or null if driven by an external signal (audio end). */
  phaseDeadline: number | null;
  phaseEnteredAt: number | null;
  answeringStartedAt: number | null;
  /** Absolute deadline for the WFD block (strict only). */
  wfdBlockDeadline: number | null;
  answers: Record<number, SubmittedAnswer>;
  /** Unsubmitted typed text per item, persisted continuously. */
  drafts: Record<number, string>;
  /** Stable attempt id per item, assigned when the item begins. */
  attemptIds: Record<number, string>;
  sequence: number;
  /** Item index whose answering timer has already emitted timer.expired. */
  timerExpiredFor: number | null;
  /** Comparability flags raised by anomalies (hidden window, interruption, device error). */
  anomalies: string[];
  comparable: boolean;
  /**
   * Debug only: multiply waiting phases (prepare / pre-audio countdown / WFD block) by this factor.
   * Answer windows are untouched so real recordings still fit. Sessions with timeScale ≠ 1 are not
   * comparable and are excluded from the learner model and review queue.
   */
  timeScale?: number;
  /**
   * Optimistic-concurrency revision, incremented by every persisted transition (commitTransition).
   * Absent on sessions created before M2 hardening (treated as legacy provenance).
   */
  revision?: number;
  /** Per-item anomalies (audio failure, recording failure, interruption) — scoped evidence exclusions. */
  itemAnomalies?: Record<number, string[]>;
  /** Created under the CI virtual-device harness (never by the product). */
  synthetic?: boolean;
  /** Item index → time it was first exposed (rendered / played) to the learner. */
  exposedAt?: Record<number, number>;
}
