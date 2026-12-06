/**
 * Orchestration between runtime, storage, assessment, evidence policy, review and sprint.
 * The exam runtime never calls this during a strict session except to persist.
 *
 * Projections (M2 §10 "异步投影"): scoring writes append-only outcome revisions; everything downstream
 * (SkillEvidence, Review retest history, AssessmentPlan outcomes) is recomputed from facts by `reproject()`,
 * so repeated or out-of-order runs converge and an older revision can never overwrite a newer projection.
 */
import { EVALUATOR_VERSION, scoreAttempt } from '../assessment/score';
import type { VerifiedOutcome } from '../assessment/types';
import { findQuestion, getQuestion } from '../exams/pte-academic/bank';
import type { ExamSession } from '../exam-core/types';
import { itemsFromOutcome, projectReview, refreshDue, reopen, type RetestFact, type ReviewItem } from '../review/items';
import { creditTasks, evaluateSprintStatus, updateTask, type Sprint } from '../sprint/engine';
import { db, type ExposureRecord } from '../storage/db';
import { latestOutcomes } from '../learner/model';
import { decodeAnalysis } from '../audio/recorder';
import { ASR_ERROR_ZH, asrStatus, asrUsable, isDesktop, transcribeBlob } from '../audio/nativeAsr';
import type { AudioAnalysis, Transcript } from '../assessment/score';
import type { SubmittedAnswer } from '../exam-core/types';
import { classifyAll, legacyExposures, type AttemptClassification, type ExposureLike } from '../evidence/policy';
import { computeSprintOutcome, type AssessmentPlan, type SprintOutcome } from '../sprint/assessment';
import { exposureFromQuestions, type ExposureIndex } from '../exams/pte-academic/bank';

/** Notify the UI that scoring records changed (scoring runs in the background after an exam). */
function notifyOutcomes() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('pte:outcomes-changed'));
}

interface SpokenEvidence { audio: AudioAnalysis | null; transcript: Transcript | null; reason?: string }

/** Test seam: replace spoken-evidence gathering (decode + ASR) in unit tests. */
let spokenEvidenceImpl: (ans: SubmittedAnswer, opts: { useAsr: boolean }) => Promise<SpokenEvidence> = defaultSpokenEvidence;
export function __setSpokenEvidence(f: typeof spokenEvidenceImpl | null) { spokenEvidenceImpl = f ?? defaultSpokenEvidence; }

/**
 * Gather the evidence for a spoken answer: acoustic analysis of the stored recording plus a transcript.
 * Transcript priority: macOS on-device recognizer (desktop) → live Web Speech transcript (browser) → none.
 */
async function defaultSpokenEvidence(ans: SubmittedAnswer, opts: { useAsr: boolean }): Promise<SpokenEvidence> {
  if (ans.answer.kind !== 'audio' || !ans.answer.recordingId) return { audio: null, transcript: null };
  const rec = await db.getRecording(ans.answer.recordingId);
  if (!rec) return { audio: null, transcript: null, reason: '录音已删除' };
  const audio = await decodeAnalysis(rec.blob);
  if (opts.useAsr && isDesktop()) {
    const st = await asrStatus();
    if (!asrUsable(st)) {
      const reason = st.authorization !== 'authorized' ? '未授权系统语音识别，可在设备检测中开启'
        : !st.onDevice ? '尚未下载英语离线识别模型，可在设备检测中下载' : '系统语音识别不可用';
      return { audio, transcript: null, reason };
    }
    const r = await transcribeBlob(rec.blob);
    if (r.ok) {
      return { audio, transcript: { text: r.text, source: 'speech_recognition', engine: `macos-${st.engine ?? 'speech'}`, wordConfidences: r.segments.map((x) => x.conf), wordTimings: r.segments.map((x) => ({ w: x.w, t: x.t, d: x.d })), noSpeech: r.noSpeech } };
    }
    return { audio, transcript: null, reason: `${ASR_ERROR_ZH[r.error] ?? r.error}${r.detail ? `：${r.detail}` : ''}` };
  }
  if (ans.answer.liveTranscript) {
    return { audio, transcript: { text: ans.answer.liveTranscript, source: 'speech_recognition', engine: 'web-speech' } };
  }
  return { audio, transcript: null, reason: isDesktop() ? undefined : '浏览器版不提供系统语音识别' };
}

// ---------------- Exposure ----------------

/** All exposures: the ledger plus a conservative backfill for legacy sessions that predate it. */
export async function allExposures(): Promise<ExposureLike[]> {
  const [ledger, sessions] = await Promise.all([db.listExposures(), db.listSessions()]);
  return [...ledger, ...legacyExposures(sessions)];
}

/** Exposure index for the picker: anything the learner has been shown, through any channel. */
export async function exposureIndex(): Promise<ExposureIndex> {
  const xs = await allExposures();
  const qs = [...new Set(xs.map((x) => x.questionId))].map((id) => findQuestion(id)).filter((q): q is NonNullable<typeof q> => !!q);
  const idx = exposureFromQuestions(qs);
  return { ...idx, questionIds: new Set([...idx.questionIds, ...xs.map((x) => x.questionId)]), familyIds: new Set([...idx.familyIds, ...xs.map((x) => x.familyId)]) };
}

/** Back-compat helper. */
export async function seenQuestionIds(): Promise<Set<string>> {
  return new Set((await allExposures()).map((x) => x.questionId));
}

export function exposureRecords(session: ExamSession, indices: number[], sequenceBase: number): ExposureRecord[] {
  const out: ExposureRecord[] = [];
  for (const i of indices) {
    const item = session.blueprint.items[i];
    const q = findQuestion(item.questionId);
    out.push({
      id: item.questionId, questionId: item.questionId, questionVersion: item.questionVersion, familyId: q?.familyId ?? `fam-${item.questionId}`,
      textHash: q?.textHash ?? item.questionId, pool: q?.pool ?? 'unknown', channel: session.mode === 'strict' ? 'exam_strict' : 'exam_practice',
      sourceId: session.id, sequence: sequenceBase + i, firstExposedAt: session.exposedAt?.[i] ?? Date.now(),
    });
  }
  return out;
}

/** Record learning-side exposure (lesson / study kit / question bank) of a learning-pool item. */
export async function recordLearningExposure(questionId: string, channel: ExposureRecord['channel'], sourceId: string) {
  const q = getQuestion(questionId);
  await db.addExposures([{ id: q.id, questionId: q.id, questionVersion: q.version, familyId: q.familyId, textHash: q.textHash, pool: q.pool, channel, sourceId, sequence: 0, firstExposedAt: Date.now() }]);
}

// ---------------- Scoring ----------------

/** In-flight scoring dedupe: one evaluation per attempt + request version at a time (M2 §10). */
const inflight = new Map<string, Promise<VerifiedOutcome | null>>();

function failedOutcome(session: ExamSession, ans: SubmittedAnswer, revision: number, why: string): VerifiedOutcome {
  const q = findQuestion(ans.questionId);
  return {
    id: `out_fail_${ans.attempt_id}_r${revision}`, attempt_id: ans.attempt_id, session_id: session.id, question_id: `${ans.questionId}@v${q?.version ?? 1}`,
    item_type: ans.type, revision, evidence_refs: [], metrics: [], practice_score: null, rubric_version: 'n/a',
    evaluator_version: EVALUATOR_VERSION, confidence: 'low', verification_status: 'failed',
    invalid_reason: `评分失败：${why}（可重试）`, errors: [], created_at: Date.now(),
  };
}

async function scoreOne(session: ExamSession, ans: SubmittedAnswer, opts: { revision: number; transcript?: Transcript | null; requestKey: string }): Promise<VerifiedOutcome | null> {
  const key = `${ans.attempt_id}|${opts.requestKey}`;
  const running = inflight.get(key);
  if (running) return running;
  const p = (async () => {
    const q = getQuestion(ans.questionId);
    let outcome: VerifiedOutcome;
    try {
      const ev = ans.answer.kind === 'audio'
        ? (opts.transcript !== undefined ? { ...(await spokenEvidenceImpl(ans, { useAsr: false })), transcript: opts.transcript } : await spokenEvidenceImpl(ans, { useAsr: true }))
        : { audio: null, transcript: null };
      outcome = scoreAttempt({
        session_id: session.id, answer: ans, question: q, audio: ev.audio, transcript: ev.transcript,
        transcriptUnavailableReason: 'reason' in ev ? ev.reason : undefined, revision: opts.revision, now: Date.now(),
      });
    } catch (e) {
      outcome = failedOutcome(session, ans, opts.revision, e instanceof Error ? e.message : String(e));
    }
    try { await db.addOutcome(outcome); } catch { return null; /* same id already stored by a concurrent run */ }
    return outcome;
  })().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/**
 * Score every submitted answer of a finished session (idempotent: attempts with an existing outcome are skipped,
 * concurrent calls share one evaluation). Scoring failure yields `failed` outcomes, never fake scores.
 */
export async function scoreSession(session: ExamSession): Promise<VerifiedOutcome[]> {
  const existing = new Set((await db.listOutcomes()).map((o) => o.attempt_id));
  const created: VerifiedOutcome[] = [];
  for (const ans of Object.values(session.answers)) {
    if (existing.has(ans.attempt_id)) continue;
    const o = await scoreOne(session, ans, { revision: 1, requestKey: 'initial' });
    if (o) { created.push(o); notifyOutcomes(); }
  }
  await reproject();
  notifyOutcomes();
  return created;
}

/** Retry a failed/partial evaluation: always a new revision; the old one is kept. */
export async function retryScoring(session: ExamSession, attemptId: string): Promise<VerifiedOutcome | null> {
  const ans = Object.values(session.answers).find((a) => a.attempt_id === attemptId);
  if (!ans) throw new Error('attempt not found');
  const prev = latestOutcomes(await db.listOutcomes()).find((o) => o.attempt_id === attemptId);
  const o = await scoreOne(session, ans, { revision: (prev?.revision ?? 0) + 1, requestKey: `retry-r${(prev?.revision ?? 0) + 1}` });
  await reproject();
  notifyOutcomes();
  return o;
}

/** Re-score one attempt with a learner self-check transcript. Creates a new revision (excluded from baseline/retest). */
export async function rescoreWithSelfCheck(session: ExamSession, attemptId: string, transcript: string): Promise<VerifiedOutcome> {
  const ans = Object.values(session.answers).find((a) => a.attempt_id === attemptId);
  if (!ans) throw new Error('attempt not found');
  const prev = latestOutcomes(await db.listOutcomes()).find((o) => o.attempt_id === attemptId);
  const rev = (prev?.revision ?? 0) + 1;
  const o = await scoreOne(session, ans, { revision: rev, transcript: { text: transcript, source: 'self_check' }, requestKey: `self-r${rev}` });
  await reproject();
  notifyOutcomes();
  if (!o) throw new Error('rescore conflict');
  return o;
}

/** Re-run on-device recognition for one attempt (e.g. after granting permission). New revision. */
export async function rescoreWithAsr(session: ExamSession, attemptId: string): Promise<VerifiedOutcome> {
  const ans = Object.values(session.answers).find((a) => a.attempt_id === attemptId);
  if (!ans) throw new Error('attempt not found');
  const prev = latestOutcomes(await db.listOutcomes()).find((o) => o.attempt_id === attemptId);
  const rev = (prev?.revision ?? 0) + 1;
  const o = await scoreOne(session, ans, { revision: rev, requestKey: `asr-r${rev}` });
  await reproject();
  notifyOutcomes();
  if (!o) throw new Error('rescore conflict');
  return o;
}

// ---------------- Projection ----------------

export interface EvidenceProjection {
  classifications: AttemptClassification[];
  evidence: AttemptClassification['evidence'];
}

export async function evidenceProjection(): Promise<EvidenceProjection> {
  const [sessions, outcomes, exposures] = await Promise.all([db.listSessions(), db.listOutcomes(), allExposures()]);
  const classifications = classifyAll(sessions, outcomes, exposures);
  return { classifications, evidence: classifications.flatMap((c) => c.evidence) };
}

let reprojecting: Promise<void> | null = null;
let again = false;
/**
 * Recompute review items and sprint outcomes from facts. Serialised; a call during a run schedules exactly one more
 * run, so the latest facts always win (old revisions cannot overwrite a newer projection).
 */
export function reproject(): Promise<void> {
  if (reprojecting) { again = true; return reprojecting; }
  reprojecting = (async () => {
    do { again = false; await reprojectOnce(); } while (again);
  })().finally(() => { reprojecting = null; });
  return reprojecting;
}

async function reprojectOnce() {
  const [sessions, outcomes] = await Promise.all([db.listSessions(), db.listOutcomes()]);
  const proj = await evidenceProjection();
  const bySession = new Map(sessions.map((s) => [s.id, s]));
  const latest = latestOutcomes(outcomes);
  const now = Date.now();
  let reviews = await db.listReviews();

  // 1. New review items from weak, diagnosis-eligible attempts (debug sessions never create reviews).
  for (const c of proj.classifications) {
    if (c.reasons.diagnosis.includes('DEBUG')) continue;
    const o = latest.find((x) => x.attempt_id === c.attemptId);
    if (!o || reviews.some((r) => r.sourceAttemptId === c.attemptId)) continue;
    const s = bySession.get(c.sessionId);
    if (s?.blueprint.assessment?.targetReviewId) continue; // a targeted retest attempt never spawns its own review
    const q = findQuestion(c.questionId);
    if (!q) continue;
    for (const r of itemsFromOutcome(o, q.type, now, q.familyId)) { await db.saveReview(r); reviews.push(r); }
  }

  // 2. Repeats (same item or family, practice) as consolidation; never retest evidence.
  for (const c of proj.classifications) {
    const o = latest.find((x) => x.attempt_id === c.attemptId);
    const q = findQuestion(c.questionId);
    if (!o || !q || c.reasons.diagnosis.includes('DEBUG')) continue;
    for (const r of reviews) {
      if (r.sourceAttemptId === c.attemptId || r.type !== q.type) continue;
      const same = r.questionId === q.id || (!!r.familyId && r.familyId === q.familyId);
      if (!same || r.repeats.some((x) => x.attemptId === c.attemptId) || o.practice_score == null) continue;
      let next: ReviewItem = r.status === 'improved' && o.practice_score < 0.8 ? reopen(r, now) : r;
      next = { ...next, repeats: [...next.repeats, { attemptId: c.attemptId, score: o.practice_score, at: o.created_at }] };
      if (next.status === 'diagnosed' || next.status === 'due' || next.status === 'new') next.status = 'practicing';
      await db.saveReview(next);
      reviews = reviews.map((x) => (x.id === next.id ? next : x));
    }
  }

  // 3. Targeted independent retests (H1).
  const facts: RetestFact[] = proj.classifications.map((c) => {
    const s = bySession.get(c.sessionId)!;
    const q = findQuestion(c.questionId);
    const ans = Object.values(s.answers).find((a) => a.attempt_id === c.attemptId)!;
    return { sessionId: s.id, targetReviewId: s.blueprint.assessment?.targetReviewId, attemptId: c.attemptId, questionId: c.questionId, familyId: q?.familyId ?? null, itemType: ans.type, at: ans.submittedAt, evidence: c.evidence, attemptReasons: c.reasons.retest };
  });
  for (const r of reviews) {
    const next = projectReview(r, facts);
    if (next !== r) { await db.saveReview(next); reviews = reviews.map((x) => (x.id === next.id ? next : x)); }
  }

  // 4. Sprint outcomes per active/closed plan (append-only revisions).
  const plans = await db.listRows<AssessmentPlan>('plans');
  const prior = await db.listRows<SprintOutcome>('sprintOutcomes');
  for (const plan of plans) {
    const prev = prior.filter((o) => o.planId === plan.id).sort((a, b) => b.revision - a.revision)[0] ?? null;
    const unusable = proj.classifications.filter((c) => c.evidence.length === 0).map((c) => {
      const s = bySession.get(c.sessionId)!;
      return { attemptId: c.attemptId, questionId: c.questionId, reasons: c.reasons.retest, role: s.blueprint.assessment?.role ?? 'none', planId: s.blueprint.assessment?.planId };
    });
    const out = computeSprintOutcome(plan, { evidence: proj.evidence, unusable }, prev, now);
    if (!prev || out.revision !== prev.revision) {
      try { await db.addRow('sprintOutcomes', out); } catch { /* concurrent identical revision */ }
      await db.appendEvents([{ event_id: `evt_so_${out.id}`, session_id: plan.id, attempt_id: null, sequence: out.revision, type: 'exam.completed', occurred_at: now, monotonic_ms: 0, payload_version: 1, payload: { kind: prev ? 'sprint.outcome_revised' : 'sprint.outcome_recorded', status: out.improvementStatus, changed: out.changedConclusion } }]);
    }
  }
}

export async function latestSprintOutcome(planId: string): Promise<SprintOutcome | null> {
  const xs = (await db.listRows<SprintOutcome>('sprintOutcomes')).filter((o) => o.planId === planId);
  return xs.sort((a, b) => b.revision - a.revision)[0] ?? null;
}

export async function loadReviews(): Promise<ReviewItem[]> {
  const now = Date.now();
  const list = await db.listReviews();
  const out: ReviewItem[] = [];
  for (const r of list) {
    const n = refreshDue(r, now);
    if (n !== r) await db.saveReview(n);
    out.push(n);
  }
  return out.sort((a, b) => a.dueAt - b.dueAt);
}

export async function activeSprint(): Promise<Sprint | null> {
  const list = await db.listSprints();
  const s = list.find((x) => x.status === 'active' || x.status === 'assessment_due' || x.status === 'assessing' || x.status === 'reviewing');
  if (!s) return null;
  // Credit tasks completed outside the task button (test started from Test page, device check, etc.).
  const [sessions, profile] = await Promise.all([db.listSessions(), db.getProfile()]);
  const credited = creditTasks(s, sessions.map((x) => ({
    id: x.id, kind: x.blueprint.kind, mode: x.mode, status: x.status, timeScale: x.timeScale, completedAt: x.completedAt,
    answered: Object.values(x.answers).map((a) => ({ type: a.type })), planId: x.blueprint.assessment?.planId, role: x.blueprint.assessment?.role,
  })), profile?.deviceCheck?.passedAt ?? null);
  let outcome: SprintOutcome | null = null;
  if (credited.assessmentPlanId) outcome = await latestSprintOutcome(credited.assessmentPlanId);
  const status = evaluateSprintStatus(credited, new Date(), outcome);
  if (credited !== s || status !== s.status) {
    const u = { ...credited, status };
    await db.saveSprint(u);
    return u;
  }
  return s;
}

export async function completeTask(sprintId: string, taskId: string, sessionId?: string) {
  const list = await db.listSprints();
  const s = list.find((x) => x.id === sprintId);
  if (!s) return;
  const u = updateTask(s, taskId, { status: 'done', completedAt: Date.now(), linkedSessionId: sessionId });
  await db.saveSprint({ ...u, status: evaluateSprintStatus(u, new Date(), null) });
}

/** Score a single answer immediately (practice-mode feedback). Idempotent per attempt. */
export async function scoreAnswerNow(session: ExamSession, attemptId: string): Promise<VerifiedOutcome | null> {
  const ans = Object.values(session.answers).find((a) => a.attempt_id === attemptId);
  if (!ans) return null;
  const only: ExamSession = { ...session, answers: { [ans.itemIndex]: ans } };
  const created = await scoreSession(only);
  if (created.length) return created[0];
  return latestOutcomes(await db.listOutcomes()).find((o) => o.attempt_id === attemptId) ?? null;
}

/**
 * Startup reconciliation (M2 §10): collect temp recordings no answer references (crash between media write and
 * submit commit), re-queue scoring for submitted answers of finished sessions that have no outcome, reproject.
 */
export async function reconcile(): Promise<{ orphanRecordings: number; rescored: number }> {
  const [sessions, recIds, outcomes] = await Promise.all([db.listSessions(), db.listRecordingIds(), db.listOutcomes()]);
  const referenced = new Set<string>();
  for (const s of sessions) for (const a of Object.values(s.answers)) if (a.answer.kind === 'audio' && a.answer.recordingId) referenced.add(a.answer.recordingId);
  let orphan = 0;
  for (const id of recIds) {
    if (referenced.has(id)) continue;
    const r = await db.getRecording(id);
    // Only temp records belonging to sessions that are no longer recording are collected.
    const owner = r && sessions.find((s) => s.id === r.sessionId);
    if (r && r.state === 'temp' && (!owner || owner.status !== 'in_progress' || Date.now() - r.createdAt > 60_000)) { await db.deleteRecording(id); orphan++; }
  }
  const scored = new Set(outcomes.map((o) => o.attempt_id));
  let rescored = 0;
  for (const s of sessions) {
    if (s.status === 'in_progress') continue;
    if (Object.values(s.answers).some((a) => !scored.has(a.attempt_id))) { rescored += (await scoreSession(s)).length; }
  }
  await reproject();
  return { orphanRecordings: orphan, rescored };
}
