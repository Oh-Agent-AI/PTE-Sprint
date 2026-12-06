/**
 * Desktop self-test for the full ASR path (webview → Rust → Swift → SpeechAnalyzer → scoring).
 * Enabled only when the app is started with PTE_ASR_SELFTEST=<path-to-wav>; prints JSON via console + window title.
 */
import { scoreAttempt } from '../assessment/score';
import { getQuestion } from '../exams/pte-academic/bank';
import { asrStatus, isDesktop, prepareAsr, transcribeBlob } from './nativeAsr';

export async function runAsrSelfTest(wavBytes: Uint8Array, questionId: string) {
  if (!isDesktop()) return null;
  let st = await asrStatus();
  const before = st.model;
  if (!st.onDevice) st = await prepareAsr();
  const r = await transcribeBlob(new Blob([wavBytes], { type: 'audio/wav' }));
  const q = getQuestion(questionId);
  const outcome = r.ok ? scoreAttempt({
    session_id: 'selftest', question: q, now: Date.now(),
    answer: { attempt_id: 'selftest', itemIndex: 0, questionId: q.id, type: q.type, answer: { kind: 'audio', recordingId: 'selftest', durationMs: 4000, endedBy: 'silence' }, submittedAt: 0, answeringMs: 4000, assistance: [] },
    audio: { durationMs: 4000, onsetMs: 300, voicedRatio: 0.85, longPauses: 0, peakLevel: 0.5, speechLevel: 0.2 },
    transcript: { text: r.text, source: 'speech_recognition', engine: `macos-${st.engine}`, wordConfidences: r.segments.map((s) => s.conf), wordTimings: r.segments, noSpeech: r.noSpeech },
  }) : null;
  return { modelBefore: before, status: st, asr: r, score: outcome?.practice_score ?? null, verification: outcome?.verification_status, errors: outcome?.errors.map((e) => e.fact + (e.words ? ' ' + e.words.join(',') : '')) };
}
