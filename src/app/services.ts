/**
 * Orchestration between runtime, storage, assessment, review and sprint.
 * The exam runtime never calls this during a strict session except to persist.
 */
import { scoreAttempt } from '../assessment/score';
import type { VerifiedOutcome } from '../assessment/types';
import { getQuestion } from '../exams/pte-academic/bank';
import type { ExamSession } from '../exam-core/types';
import { applyAttempt, itemsFromOutcome, refreshDue, reopen, type ReviewItem } from '../review/items';
import { creditTasks, evaluateSprintStatus, updateTask, type Sprint } from '../sprint/engine';
import { db } from '../storage/db';
import { latestOutcomes } from '../learner/model';
import { decodeAnalysis } from '../audio/recorder';
import { ASR_ERROR_ZH, asrStatus, asrUsable, isDesktop, transcribeBlob } from '../audio/nativeAsr';
import type { AudioAnalysis, Transcript } from '../assessment/score';
import type { SubmittedAnswer } from '../exam-core/types';

/** Notify the UI that scoring records changed (scoring runs in the background after an exam). */
function notifyOutcomes() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('pte:outcomes-changed'));
}

interface SpokenEvidence { audio: AudioAnalysis | null; transcript: Transcript | null; reason?: string }

/**
 * Gather the evidence for a spoken answer: acoustic analysis of the stored recording plus a transcript.
 * Transcript priority: macOS on-device recognizer (desktop) → live Web Speech transcript (browser) → none.
 */
async function spokenEvidence(ans: SubmittedAnswer, opts: { useAsr: boolean }): Promise<SpokenEvidence> {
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

export async function seenQuestionIds(): Promise<Set<string>> {
  const sessions = await db.listSessions();
  const s = new Set<string>();
  for (const ses of sessions) for (const a of Object.values(ses.answers)) s.add(a.questionId);
  return s;
}

/**
 * Score every submitted answer of a finished session (idempotent: attempts with an
 * existing outcome are skipped). Scoring failure yields `failed` outcomes, never fake scores.
 */
export async function scoreSession(session: ExamSession, transcripts: Record<string, string> = {}): Promise<VerifiedOutcome[]> {
  const existing = new Set((await db.listOutcomes()).map((o) => o.attempt_id));
  const created: VerifiedOutcome[] = [];
  for (const ans of Object.values(session.answers)) {
    if (existing.has(ans.attempt_id)) continue;
    const q = getQuestion(ans.questionId);
    let outcome: VerifiedOutcome;
    try {
      const ev = ans.answer.kind === 'audio' ? await spokenEvidence(ans, { useAsr: true }) : { audio: null, transcript: null };
      const extra = transcripts[ans.attempt_id];
      outcome = scoreAttempt({
        session_id: session.id, answer: ans, question: q, audio: ev.audio,
        transcript: ev.transcript ?? (extra ? { text: extra, source: 'speech_recognition' } : null),
        transcriptUnavailableReason: 'reason' in ev ? ev.reason : undefined,
        now: Date.now(),
      });
    } catch (e) {
      outcome = {
        id: `out_fail_${ans.attempt_id}`, attempt_id: ans.attempt_id, session_id: session.id, question_id: `${q.id}@v${q.version}`,
        item_type: q.type, revision: 1, evidence_refs: [], metrics: [], practice_score: null, rubric_version: 'n/a',
        evaluator_version: 'n/a', confidence: 'low', verification_status: 'failed',
        invalid_reason: `评分失败：${e instanceof Error ? e.message : String(e)}（可重试）`, errors: [], created_at: Date.now(),
      };
    }
    await db.addOutcome(outcome);
    created.push(outcome);
    notifyOutcomes();
  }
  // Debug-timed sessions are kept for inspection but never feed reviews (they are not real practice evidence).
  if (!session.timeScale) await updateReviewsFromOutcomes(created);
  notifyOutcomes();
  return created;
}

/** Re-score one attempt with a learner self-check transcript. Creates a new revision. */
export async function rescoreWithSelfCheck(session: ExamSession, attemptId: string, transcript: string): Promise<VerifiedOutcome> {
  const ans = Object.values(session.answers).find((a) => a.attempt_id === attemptId);
  if (!ans) throw new Error('attempt not found');
  const prev = latestOutcomes(await db.listOutcomes()).find((o) => o.attempt_id === attemptId);
  const q = getQuestion(ans.questionId);
  let audio = null;
  if (ans.answer.kind === 'audio' && ans.answer.recordingId) {
    const rec = await db.getRecording(ans.answer.recordingId);
    if (rec) audio = await decodeAnalysis(rec.blob);
  }
  const outcome = scoreAttempt({
    session_id: session.id, answer: ans, question: q, audio,
    transcript: { text: transcript, source: 'self_check' }, revision: (prev?.revision ?? 0) + 1, now: Date.now(),
  });
  await db.addOutcome(outcome);
  if (!session.timeScale) await updateReviewsFromOutcomes([outcome]);
  notifyOutcomes();
  return outcome;
}

/** Re-run on-device recognition for one attempt (e.g. after granting permission). New revision. */
export async function rescoreWithAsr(session: ExamSession, attemptId: string): Promise<VerifiedOutcome> {
  const ans = Object.values(session.answers).find((a) => a.attempt_id === attemptId);
  if (!ans) throw new Error('attempt not found');
  const prev = latestOutcomes(await db.listOutcomes()).find((o) => o.attempt_id === attemptId);
  const ev = await spokenEvidence(ans, { useAsr: true });
  const outcome = scoreAttempt({
    session_id: session.id, answer: ans, question: getQuestion(ans.questionId), audio: ev.audio, transcript: ev.transcript,
    transcriptUnavailableReason: ev.reason, revision: (prev?.revision ?? 0) + 1, now: Date.now(),
  });
  await db.addOutcome(outcome);
  if (!session.timeScale) await updateReviewsFromOutcomes([outcome]);
  notifyOutcomes();
  return outcome;
}

async function updateReviewsFromOutcomes(outcomes: VerifiedOutcome[]) {
  if (!outcomes.length) return;
  let reviews = await db.listReviews();
  const now = Date.now();
  for (const o of outcomes) {
    const qid = o.question_id.split('@')[0];
    const type = getQuestion(qid).type;
    // Apply to existing items of the same type (repeat vs independent retest is decided inside).
    const touched: ReviewItem[] = [];
    for (const r of reviews) {
      if (r.type !== type || r.sourceAttemptId === o.attempt_id) continue;
      if (r.status === 'improved' && o.practice_score != null && o.practice_score < 0.8 && r.questionId === qid) {
        touched.push(reopen(r, now));
        continue;
      }
      if (r.status === 'improved') continue;
      const next = applyAttempt(r, { attemptId: o.attempt_id, questionId: qid, type, score: o.practice_score, at: now });
      if (next !== r) touched.push(next);
    }
    // A self-check revision of an attempt that already produced a review item: don't duplicate.
    const already = reviews.some((r) => r.sourceAttemptId === o.attempt_id);
    const fresh = already ? [] : itemsFromOutcome(o, type, now);
    for (const t of [...touched, ...fresh]) await db.saveReview(t);
    const ids = new Set([...touched, ...fresh].map((t) => t.id));
    reviews = [...reviews.filter((r) => !ids.has(r.id)), ...touched, ...fresh];
  }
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
  const s = list.find((x) => x.status === 'active' || x.status === 'assessment_due' || x.status === 'reviewing');
  if (!s) return null;
  // Credit tasks completed outside the task button (test started from Test page, device check, etc.).
  const [sessions, profile] = await Promise.all([db.listSessions(), db.getProfile()]);
  const credited = creditTasks(s, sessions.map((x) => ({
    id: x.id, kind: x.blueprint.kind, mode: x.mode, status: x.status, timeScale: x.timeScale, completedAt: x.completedAt,
    answered: Object.values(x.answers).map((a) => ({ type: a.type })),
  })), profile?.deviceCheck?.passedAt ?? null);
  const status = evaluateSprintStatus(credited, new Date());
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
  await db.saveSprint({ ...u, status: evaluateSprintStatus(u, new Date()) });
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
