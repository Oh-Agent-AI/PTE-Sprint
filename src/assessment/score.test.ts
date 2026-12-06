import { describe, expect, it } from 'vitest';
import { getQuestion } from '../exams/pte-academic/bank';
import type { SubmittedAnswer } from '../exam-core/types';
import { analyzeSamples, scoreAttempt } from './score';
import { alignWords, tokenize } from './text';

const wfdAns = (text: string): SubmittedAnswer => ({ attempt_id: 'a1', itemIndex: 0, questionId: 'wfd-001', type: 'WFD', answer: { kind: 'text', text, endedBy: 'user' }, submittedAt: 0, answeringMs: 9000, assistance: [] });
const audioAns = (recordingId: string | null, endedBy: 'silence' | 'device_error' = 'silence'): SubmittedAnswer => ({ attempt_id: 'a2', itemIndex: 0, questionId: 'rs-001', type: 'RS', answer: { kind: 'audio', recordingId, durationMs: 5000, endedBy }, submittedAt: 0, answeringMs: 5000, assistance: [] });
const goodAudio = { durationMs: 5000, onsetMs: 600, voicedRatio: 0.8, longPauses: 0, peakLevel: 0.4, speechLevel: 0.1 };

describe('tokenize / align', () => {
  it('normalises case and punctuation', () => {
    expect(tokenize("The library's closed, on Public-Holidays.")).toEqual(['the', "library's", 'closed', 'on', 'public', 'holidays']);
  });
  it('aligns deletions and substitutions', () => {
    const ops = alignWords(['the', 'cat', 'sat'], ['cat', 'sit']);
    expect(ops.map((o) => o.op)).toEqual(['del', 'match', 'sub']);
  });
});

describe('WFD scoring', () => {
  const q = getQuestion('wfd-001'); // The library will be closed on public holidays.
  it('perfect answer', () => {
    const o = scoreAttempt({ session_id: 's', answer: wfdAns('The library will be closed on public holidays.'), question: q, now: 0 });
    expect(o.practice_score).toBe(1);
    expect(o.verification_status).toBe('verified');
    expect(o.errors).toHaveLength(0);
  });
  it('detects missing function words and misspellings', () => {
    const o = scoreAttempt({ session_id: 's', answer: wfdAns('library will closed on public holidys'), question: q, now: 0 });
    expect(o.metrics.find((m) => m.key === 'words_correct')!.value).toBe(5);
    const codes = o.errors.map((e) => e.code);
    expect(codes).toContain('misspelling');
    expect(codes).toContain('missed_function_word');
    expect(o.errors.find((e) => e.code === 'missed_function_word')!.words).toEqual(['the', 'be']);
  });
  it('empty answer is a real zero with no_response, not a failure', () => {
    const o = scoreAttempt({ session_id: 's', answer: wfdAns(''), question: q, now: 0 });
    expect(o.practice_score).toBe(0);
    expect(o.errors[0].code).toBe('no_response');
  });
});

describe('spoken scoring', () => {
  const q = getQuestion('rs-001');
  it('missing recording → failed, no fabricated score', () => {
    const o = scoreAttempt({ session_id: 's', answer: audioAns(null, 'device_error'), question: q, now: 0 });
    expect(o.verification_status).toBe('failed');
    expect(o.practice_score).toBeNull();
  });
  it('no transcript → partial; fluency metrics only', () => {
    const o = scoreAttempt({ session_id: 's', answer: audioAns('r'), question: q, audio: goodAudio, now: 0 });
    expect(o.verification_status).toBe('partial');
    expect(o.practice_score).toBeNull();
    expect(o.metrics.some((m) => m.key === 'onset_ms')).toBe(true);
  });
  it('silent recording → partial no_response', () => {
    const o = scoreAttempt({ session_id: 's', answer: audioAns('r'), question: q, audio: { ...goodAudio, onsetMs: null, peakLevel: 0.005 }, now: 0 });
    expect(o.verification_status).toBe('partial');
    expect(o.errors[0].code).toBe('no_response');
  });
  it('transcript → content alignment and verified', () => {
    const o = scoreAttempt({ session_id: 's', answer: audioAns('r'), question: q, audio: goodAudio, transcript: { text: 'please submit assignment before end of week', source: 'speech_recognition' }, now: 0 });
    expect(o.verification_status).toBe('verified');
    expect(o.practice_score).toBeGreaterThan(0.5);
    expect(o.errors.find((e) => e.code === 'missed_function_word')!.words).toEqual(['your', 'the', 'the']);
  });
});

describe('analyzeSamples', () => {
  it('detects onset and long pauses', () => {
    const sr = 8000;
    const seg = (ms: number, amp: number) => Array.from({ length: (sr * ms) / 1000 }, (_, i) => amp * Math.sin(i / 3));
    const samples = Float32Array.from([...seg(500, 0), ...seg(800, 0.3), ...seg(900, 0), ...seg(800, 0.3), ...seg(300, 0)]);
    const a = analyzeSamples(samples, sr);
    expect(a.onsetMs).toBeGreaterThanOrEqual(480);
    expect(a.onsetMs).toBeLessThanOrEqual(520);
    expect(a.longPauses).toBe(1);
  });
  it('pure silence has no onset', () => {
    expect(analyzeSamples(new Float32Array(8000), 8000).onsetMs).toBeNull();
  });
});

describe('spoken scoring with on-device ASR transcripts', () => {
  const q = getQuestion('rs-001');
  const base = { session_id: 's', answer: audioAns('r'), question: q, audio: goodAudio, now: 0 };
  it('recognizer returned no words but audio had speech → partial, not a zero', () => {
    const o = scoreAttempt({ ...base, transcript: { text: '', source: 'speech_recognition', engine: 'macos-speech-ondevice', noSpeech: true } });
    expect(o.verification_status).toBe('partial');
    expect(o.practice_score).toBeNull();
    expect(o.errors[0].code).toBe('transcript_unavailable');
  });
  it('several low-confidence words downgrade confidence', () => {
    const o = scoreAttempt({ ...base, transcript: { text: 'please submit your assignment', source: 'speech_recognition', engine: 'macos-speech-ondevice', wordConfidences: [0.95, 0.3, 0.95, 0.4] } });
    expect(o.verification_status).toBe('verified');
    expect(o.confidence).toBe('low');
  });
  it('very low mean confidence → transcript untrusted, content not scored (no blame)', () => {
    const o = scoreAttempt({ ...base, transcript: { text: 'please submit your assignment', source: 'speech_recognition', engine: 'macos-speech-ondevice', wordConfidences: [0.9, 0.2, 0.3, 0.1] } });
    expect(o.verification_status).toBe('partial');
    expect(o.practice_score).toBeNull();
    expect(o.errors.map((e) => e.code)).toEqual(['transcript_unavailable']);
  });
  it('degenerate repetition is untrusted', () => {
    const o = scoreAttempt({ ...base, transcript: { text: 'I I I I I I I and and and', source: 'speech_recognition' } });
    expect(o.verification_status).toBe('partial');
  });
  it('numbers, UK spelling and sound-alike ASR errors do not count as mistakes', () => {
    const q2 = getQuestion('rs-012'); // The tutorial will start ten minutes later than usual.
    const o = scoreAttempt({ ...base, question: q2, answer: { ...audioAns('r'), questionId: 'rs-012' }, transcript: { text: 'The tutorial will start 10 minutes later than usual.', source: 'speech_recognition' } });
    expect(o.metrics.find((m) => m.key === 'content_ratio')!.value).toBe(1);
    const q3 = getQuestion('ra-005');
    const o3 = scoreAttempt({ ...base, question: q3, answer: { ...audioAns('r'), questionId: 'ra-005', type: 'RA' }, transcript: { text: 'Regular physical activity does not have to be intense to be beneficial, a brisk 30 minute walk on most days of the week can improve hard health lift your mood and help you sleep more deeply.', source: 'speech_recognition' } });
    expect(o3.errors.filter((e) => e.code !== 'long_pauses' && e.code !== 'late_start')).toHaveLength(0);
    expect(o3.invalid_reason).toContain('heart ≈ hard');
  });
  it('all-zero confidences mean "not reported" and are ignored', () => {
    const o = scoreAttempt({ ...base, transcript: { text: 'please submit your assignment', source: 'speech_recognition', engine: 'macos-speech-ondevice', wordConfidences: [0, 0, 0, 0] } });
    expect(o.confidence).toBe('medium');
    expect(o.evidence_refs).toContain('transcript:macos-speech-ondevice');
  });
  it('explains why no transcript is available', () => {
    const o = scoreAttempt({ ...base, transcriptUnavailableReason: '未授权系统语音识别' });
    expect(o.errors[0].fact).toContain('未授权系统语音识别');
  });
});

describe('WFD v2 rules', () => {
  const sc = (id: string, text: string) => scoreAttempt({ session_id: 's', answer: { ...wfdAns(text), questionId: id }, question: getQuestion(id), now: 0 });
  it('accepts British spelling', () => {
    expect(sc('wfd-008', 'Ancient trade routes connected distant civilisations across the desert').practice_score).toBe(1);
  });
  it('wrong word form loses the point but is not called a spelling error', () => {
    const o = sc('wfd-010', 'Online courses allows learners to study at their own pace');
    expect(o.practice_score).toBe(0.9);
    expect(o.errors.map((e) => e.code)).toEqual(['word_substitution']);
  });
  it('one stray extra word is free; padding is penalised', () => {
    expect(sc('wfd-002', 'Scientists have developed a new method to measure the air pollution').practice_score).toBe(1);
    const pad = sc('wfd-003', 'Students are encouraged to attend every seminar seminar seminar seminar');
    expect(pad.practice_score).toBeCloseTo(5 / 7, 5);
    expect(pad.practice_score!).toBeLessThan(1);
  });
  it('never below zero', () => {
    expect(sc('wfd-007', 'x y z w q r s t u v a b c d e f').practice_score).toBe(0);
  });
});
