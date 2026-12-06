/**
 * Deterministic practice scoring (PRD §9). Produces VerifiedOutcome records.
 *
 * - WFD: objective word-level scoring (one point per correctly spelled reference word, order-insensitive).
 * - RA / RS: acoustic metrics from the recording + content alignment when a transcript exists.
 *   No transcript → content is `partial` until the learner completes a self-check; never a fake zero.
 */
import { newId } from '../exam-core/ids';
import type { SubmittedAnswer } from '../exam-core/types';
import type { QuestionVersion } from '../exams/pte-academic/bank';
import { alignWords, editDistance, isFunctionWord, tokenize } from './text';
import { matchContent, type ContentOp } from './content';
import { assessFluency, type WordTiming } from './fluency';
import { ukToUs } from './normalize';
import { orderedMatch, ORDERED_MATCH_VERSION } from './ordered';
import type { Confidence, ErrorPattern, Metric, VerifiedOutcome } from './types';

export const EVALUATOR_VERSION = 'sprint-eval-0.3.0';
/** Content share of the spoken practice score; the rest is fluency. */
export const CONTENT_WEIGHT = { RA: 0.55, RS: 0.75 } as const;
export const RUBRIC_VERSIONS = { WFD: 'wfd-words-v2', RS: 'rs-content-fluency-v2', RA: 'ra-content-fluency-v2' } as const;

export interface AudioAnalysis {
  durationMs: number;
  /** Time from recording start to first detected speech (ms), null if no speech detected. */
  onsetMs: number | null;
  /** Fraction of frames above the voice threshold after onset. */
  voicedRatio: number;
  /** Count of silent gaps ≥ 600ms after onset and before the last speech frame. */
  longPauses: number;
  peakLevel: number;
  /** Average RMS during speech frames (0..1). */
  speechLevel: number;
}

export interface Transcript {
  text: string;
  source: 'speech_recognition' | 'self_check';
  /** Engine id, e.g. 'macos-speech-ondevice' or 'web-speech'. */
  engine?: string;
  /** Per-word recognizer confidence 0..1 (macOS reports 0 for every word on some versions = "not provided"). */
  wordConfidences?: number[];
  /** Recognizer word timings (seconds from recording start); enables speech-rate and hesitation measures. */
  wordTimings?: WordTiming[];
  /** The recognizer ran and heard no speech. */
  noSpeech?: boolean;
}

/** Fraction of recognized words below this confidence marks the transcript as unreliable. */
export const LOW_WORD_CONF = 0.5;

export interface ScoreInput {
  session_id: string;
  answer: SubmittedAnswer;
  question: QuestionVersion;
  audio?: AudioAnalysis | null;
  /** Transcript of the learner's speech, if any reliable source exists. */
  transcript?: Transcript | null;
  revision?: number;
  /** Why no transcript was produced (shown to the learner). */
  transcriptUnavailableReason?: string;
  now: number;
}

export function scoreAttempt(input: ScoreInput): VerifiedOutcome {
  switch (input.question.type) {
    case 'WFD': return scoreWFD(input);
    case 'RS':
    case 'RA': return scoreSpoken(input);
  }
}

function base(input: ScoreInput, rubric: string): Omit<VerifiedOutcome, 'metrics' | 'practice_score' | 'confidence' | 'verification_status' | 'invalid_reason' | 'errors'> {
  return {
    id: newId('out'),
    attempt_id: input.answer.attempt_id,
    session_id: input.session_id,
    question_id: `${input.question.id}@v${input.question.version}`,
    item_type: input.question.type,
    revision: input.revision ?? 1,
    evidence_refs: [],
    rubric_version: rubric,
    evaluator_version: EVALUATOR_VERSION,
    created_at: input.now,
  };
}

/** Accepted spelling variants: British and American spellings are both correct (PTE accepts either). */
function spellingKey(w: string): string { return ukToUs(w); }

/** Grammatical-form slips (allow/allows, develop/developed) are wrong words, but a listening/grammar issue, not spelling. */
function isInflectionVariant(ref: string, hyp: string): boolean {
  const strip = (x: string) => x.replace(/(ies|es|s|ied|ed|d|ing)$/, '');
  return ref !== hyp && strip(ref).length >= 3 && (strip(ref) === strip(hyp) || strip(ref) === hyp || ref === strip(hyp));
}

/**
 * Surplus words (beyond the reference length, not attempts at reference words) cancel one correct word each,
 * after a tolerance of WFD_EXTRA_TOLERANCE — one stray word is a slip, several are padding.
 */
export const WFD_EXTRA_PENALTY = 1;
export const WFD_EXTRA_TOLERANCE = 1;

export function scoreWFD(input: ScoreInput): VerifiedOutcome {
  const ans = input.answer.answer;
  const b = base(input, RUBRIC_VERSIONS.WFD);
  const text = ans.kind === 'text' ? ans.text : '';
  const ref = tokenize(input.question.text);
  const hyp = tokenize(text);
  const errors: ErrorPattern[] = [];

  // Order-insensitive multiset matching on spelling keys (UK/US variants are equal).
  const pool = new Map<string, number>();
  for (const w of hyp) pool.set(spellingKey(w), (pool.get(spellingKey(w)) ?? 0) + 1);
  const missed: string[] = [];
  let correct = 0;
  for (const w of ref) {
    const k = spellingKey(w);
    const c = pool.get(k) ?? 0;
    if (c > 0) { correct++; pool.set(k, c - 1); } else missed.push(w);
  }
  // Leftover typed words, in original form.
  const leftCount = new Map(pool);
  const leftovers: string[] = [];
  for (const w of hyp) { const k = spellingKey(w); const c = leftCount.get(k) ?? 0; if (c > 0) { leftovers.push(w); leftCount.set(k, c - 1); } }

  const misspelled: string[] = [];
  const wrongForm: string[] = [];
  const trulyMissing: string[] = [];
  for (const w of missed) {
    const fi = leftovers.findIndex((h) => isInflectionVariant(w, h));
    if (fi >= 0) { wrongForm.push(`${w} → ${leftovers[fi]}`); leftovers.splice(fi, 1); continue; }
    const si = leftovers.findIndex((h) => w.length > 3 && editDistance(h, w) <= Math.max(1, Math.floor(w.length / 4)));
    if (si >= 0) { misspelled.push(`${w} → ${leftovers[si]}`); leftovers.splice(si, 1); } else trulyMissing.push(w);
  }
  // Remaining leftovers are extra words. Penalise only words that push the answer past the reference length
  // (a wrong guess in place of a missed word is already "missed"; padding/repetition is the gaming pattern).
  const surplus = Math.max(0, hyp.length - ref.length);
  const penalised = Math.max(0, Math.min(leftovers.length, surplus) - WFD_EXTRA_TOLERANCE);
  const points = Math.max(0, correct - WFD_EXTRA_PENALTY * penalised);

  if (hyp.length === 0) {
    errors.push({ code: 'no_response', skill: 'listening.recall', fact: '未输入任何内容。' });
  }
  if (misspelled.length) errors.push({ code: 'misspelling', skill: 'writing.spelling', fact: `${misspelled.length} 个词拼写有误。`, words: misspelled });
  if (wrongForm.length) errors.push({ code: 'word_substitution', skill: 'listening.recall', fact: `${wrongForm.length} 个词的词形不对（单复数/时态），注意听词尾。`, words: wrongForm });
  const fnMissed = trulyMissing.filter(isFunctionWord);
  const contentMissed = trulyMissing.filter((w) => !isFunctionWord(w));
  if (fnMissed.length) errors.push({ code: 'missed_function_word', skill: 'listening.recall', fact: `漏写 ${fnMissed.length} 个功能词（冠词/介词/助动词等）。`, words: fnMissed });
  if (contentMissed.length && hyp.length) errors.push({ code: 'missed_content_word', skill: 'listening.recall', fact: `漏写 ${contentMissed.length} 个实词。`, words: contentMissed });
  if (leftovers.length) {
    errors.push({ code: 'extra_words', skill: 'listening.recall', fact: penalised
      ? `多写 ${leftovers.length} 个原句中没有的词；超出原句长度的多余词（第 2 个起）各抵消 1 个正确词，共扣 ${penalised} 个（避免靠重复/堆词得分）。`
      : `写了 ${leftovers.length} 个原句中没有的词（不扣分，但请只写听到的内容）。`, words: leftovers });
  }

  const metrics: Metric[] = [
    { key: 'words_correct', label: '正确词数', value: correct, unit: 'words' },
    { key: 'words_total', label: '参考词数', value: ref.length, unit: 'words' },
    { key: 'misspelled', label: '拼写错误', value: misspelled.length, unit: 'count' },
    { key: 'extra_penalised', label: '多余词扣减', value: penalised, unit: 'count' },
    { key: 'answer_ms', label: '作答用时', value: input.answer.answeringMs, unit: 'ms' },
  ];
  return {
    ...b,
    evidence_refs: [`answer:${input.answer.attempt_id}`],
    metrics,
    practice_score: ref.length ? points / ref.length : null,
    confidence: 'high',
    verification_status: 'verified',
    invalid_reason: null,
    errors,
    alignment: alignWords(ref.map(spellingKey), hyp.map(spellingKey)),
  };
}

export function scoreSpoken(input: ScoreInput): VerifiedOutcome {
  const ans = input.answer.answer;
  const rubric = input.question.type === 'RA' ? RUBRIC_VERSIONS.RA : RUBRIC_VERSIONS.RS;
  const b = base(input, rubric);
  const errors: ErrorPattern[] = [];
  const metrics: Metric[] = [];
  const evidence: string[] = [];

  if (ans.kind !== 'audio') throw new Error('spoken item requires audio answer');
  if (ans.recordingId) evidence.push(`recording:${ans.recordingId}`);

  // 1. Audio quality gate.
  const audio = input.audio;
  if (!ans.recordingId || !audio || ans.endedBy === 'device_error') {
    return {
      ...b, evidence_refs: evidence, metrics: [], practice_score: null, confidence: 'low',
      verification_status: 'failed',
      invalid_reason: ans.endedBy === 'device_error' ? '录音设备异常或会话中断，本题无法评估。' : '没有可用录音，本题无法评估。',
      errors: [],
    };
  }
  if (audio.onsetMs == null || audio.peakLevel < 0.02) {
    errors.push({ code: 'no_response', skill: 'speaking.content', fact: '录音中未检测到语音（可能未作答或麦克风音量过低）。' });
    return {
      ...b, evidence_refs: evidence,
      metrics: [{ key: 'duration_ms', label: '录音时长', value: audio.durationMs, unit: 'ms' }],
      practice_score: null, confidence: 'medium', verification_status: 'partial',
      invalid_reason: '未检测到语音；请回放确认麦克风是否正常。', errors,
    };
  }

  // 2. Fluency metrics (observable).
  metrics.push(
    { key: 'onset_ms', label: '开口延迟', value: Math.round(audio.onsetMs), unit: 'ms' },
    { key: 'duration_ms', label: '录音时长', value: Math.round(audio.durationMs), unit: 'ms' },
    { key: 'voiced_ratio', label: '发声占比', value: round(audio.voicedRatio), unit: 'ratio' },
    { key: 'long_pauses', label: '长停顿(≥0.6s)', value: audio.longPauses, unit: 'count' },
  );
  if (audio.onsetMs > 2500) errors.push({ code: 'late_start', skill: 'exam.time_management', fact: `录音开始后 ${(audio.onsetMs / 1000).toFixed(1)} 秒才开口；较长的开口延迟可能导致录音因静音而结束。` });
  const timings = input.transcript?.source === 'speech_recognition' ? input.transcript.wordTimings : undefined;
  const flu = assessFluency(audio, timings);
  const pauseCount = Math.max(audio.longPauses, flu.hesitations.length);
  if (pauseCount >= (input.question.type === 'RA' ? 3 : 2)) {
    const where = flu.hesitations.filter((h) => !h.atBoundary).map((h) => h.word);
    errors.push({ code: 'long_pauses', skill: 'speaking.fluency', fact: `作答中出现 ${pauseCount} 次明显停顿${where.length ? '，其中在这些词后停顿（意群中间）' : '。'}`, words: where.length ? where : undefined });
  }
  if (flu.rateWps != null) {
    metrics.push({ key: 'speech_rate', label: '语速', value: Math.round(flu.rateWps * 10) / 10, unit: '词/秒' });
    if (flu.rateWps < 2.0) errors.push({ code: 'long_pauses', skill: 'speaking.fluency', fact: `语速偏慢（${flu.rateWps.toFixed(1)} 词/秒；流利朗读通常为 2–4.5 词/秒）。` });
  }
  if (flu.hesitations.length) metrics.push({ key: 'hesitations', label: '拖长/犹豫词', value: flu.hesitations.length, unit: 'count' });
  const fluency = flu.index;

  // 3. Content (needs a transcript).
  let content: number | null = null;
  let confidence: Confidence = 'low';
  const tr = input.transcript;
  let transcriptNote: string | null = null;
  let uncertainNote: string | null = null;
  let contentOps: ContentOp[] | undefined;
  if (tr && tr.source === 'speech_recognition' && !tr.text.trim()) {
    // Recognizer heard nothing although the acoustic gate found speech: transcript unreliable, don't score content.
    errors.push({ code: 'transcript_unavailable', skill: 'speaking.content', fact: '语音识别没有识别出任何单词，但录音中检测到声音（可能是口音、音量或噪声影响）。内容维度未评估，请回放后自查。' });
    transcriptNote = '语音识别未返回文字，内容待自查';
  } else if (tr && tr.text.trim()) {
    const m = matchContent(input.question.text, tr.text, tr.source === 'self_check' ? undefined : tr.wordConfidences);
    contentOps = m.ops;
    const srcNote = tr.source === 'self_check' ? '（依据你的自查标注）' : '（依据语音识别，可能存在识别误差）';
    if (m.untrustedReason) {
      errors.push({ code: 'transcript_unavailable', skill: 'speaking.content', fact: `${m.untrustedReason}，本题内容维度不评分，避免误判。请回放录音并完成自查。` });
      transcriptNote = `${m.untrustedReason}，内容待自查`;
      confidence = 'low';
    } else {
      const c = m.content ?? 0;
      content = c;
      if (m.missedFunction.length) errors.push({ code: 'missed_function_word', skill: 'listening.recall', fact: `遗漏 ${m.missedFunction.length} 个功能词${srcNote}。`, words: m.missedFunction });
      if (m.missedContent.length) errors.push({ code: 'missed_content_word', skill: 'speaking.content', fact: `遗漏 ${m.missedContent.length} 个实词${srcNote}。`, words: m.missedContent });
      if (m.substitutions.length) errors.push({ code: 'word_substitution', skill: 'speaking.content', fact: `${m.substitutions.length} 处词语与原文不一致${srcNote}。`, words: m.substitutions });
      if (c < 0.5 && input.question.type === 'RS') errors.push({ code: 'incomplete_response', skill: 'listening.recall', fact: '复述内容不足原句一半。' });
      if (m.uncertain.length) uncertainNote = `${m.uncertain.length} 个词识别结果与原词发音接近，按半分计（可能是识别误差，也可能是发音不清）：${m.uncertain.join('，')}`;
      metrics.push({ key: 'content_ratio', label: '内容覆盖', value: round(c), unit: 'ratio', note: tr.engine ?? tr.source });
      const om = orderedMatch(input.question.text, tr.text);
      metrics.push({ key: 'ordered_match', label: '有序内容匹配率', value: om.ratio, unit: 'ratio', note: ORDERED_MATCH_VERSION });
      if (om.inserted) metrics.push({ key: 'inserted_words', label: '额外插入词', value: om.inserted, unit: 'count' });
      if (m.uncertain.length) metrics.push({ key: 'uncertain_words', label: '发音接近词', value: m.uncertain.length, unit: 'count' });
      if (tr.source === 'self_check') {
        confidence = 'low';
      } else if (m.meanConfidence != null) {
        metrics.push({ key: 'asr_mean_conf', label: '平均识别置信度', value: round(m.meanConfidence), unit: 'ratio' });
        const confs = tr.wordConfidences!.filter((x) => x > 0);
        const low = confs.filter((x) => x < LOW_WORD_CONF).length / confs.length;
        confidence = low > 0.3 ? 'low' : m.meanConfidence >= 0.9 ? 'high' : 'medium';
      } else {
        confidence = 'medium';
      }
    }
    metrics.push({ key: 'transcript', label: '识别文本', value: null, unit: 'text', note: tr.text });
  } else {
    const why = input.transcriptUnavailableReason ? `（${input.transcriptUnavailableReason}）` : '';
    errors.push({ code: 'transcript_unavailable', skill: 'speaking.content', fact: `当前没有可用的语音转写${why}，内容维度尚未评估。请回放录音并完成自查。` });
  }
  if (tr?.text.trim()) evidence.push(`transcript:${tr.source === 'self_check' ? 'self_check' : (tr.engine ?? tr.source)}`);

  // Per-type weights. RS is primarily a recall task (content dominates); RA content is easy to get right
  // when reading, so fluency carries more weight. Internal weights pending calibration (PRD §9).
  const w = CONTENT_WEIGHT[input.question.type as 'RA' | 'RS'];
  const practice = content == null ? null : round(w * content + (1 - w) * fluency);
  return {
    ...b,
    evidence_refs: evidence,
    metrics: [...metrics, { key: 'fluency_index', label: '流利度指数', value: round(fluency), unit: 'ratio', note: flu.components.map((c) => c.why).join('；') || '内部练习指标，非 PTE 官方分' }],
    practice_score: practice,
    confidence,
    verification_status: content == null ? 'partial' : 'verified',
    invalid_reason: content == null ? (transcriptNote ?? '内容维度待自查') : uncertainNote,
    errors,
    alignment: contentOps,
  };
}

const round = (x: number) => Math.round(x * 100) / 100;

/**
 * Compute acoustic metrics from mono PCM samples. Pure — the browser layer
 * decodes audio and passes samples in, which keeps this unit-testable.
 */
export function analyzeSamples(samples: Float32Array, sampleRate: number): AudioAnalysis {
  const frameMs = 20;
  const frame = Math.max(1, Math.floor((sampleRate * frameMs) / 1000));
  const rms: number[] = [];
  let peak = 0;
  for (let i = 0; i < samples.length; i += frame) {
    let sum = 0;
    const end = Math.min(samples.length, i + frame);
    for (let j = i; j < end; j++) { const v = samples[j]; sum += v * v; if (Math.abs(v) > peak) peak = Math.abs(v); }
    rms.push(Math.sqrt(sum / (end - i)));
  }
  const sorted = [...rms].sort((a, b) => a - b);
  const noise = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
  const threshold = Math.max(0.012, noise * 3);
  const voiced = rms.map((r) => r > threshold);
  const first = voiced.indexOf(true);
  const last = voiced.lastIndexOf(true);
  const durationMs = (samples.length / sampleRate) * 1000;
  if (first < 0) return { durationMs, onsetMs: null, voicedRatio: 0, longPauses: 0, peakLevel: peak, speechLevel: 0 };
  let pauses = 0, run = 0, voicedCount = 0, speechSum = 0;
  const minPause = Math.ceil(600 / frameMs);
  for (let k = first; k <= last; k++) {
    if (voiced[k]) { if (run >= minPause) pauses++; run = 0; voicedCount++; speechSum += rms[k]; } else run++;
  }
  return {
    durationMs,
    onsetMs: first * frameMs,
    voicedRatio: voicedCount / (last - first + 1),
    longPauses: pauses,
    peakLevel: peak,
    speechLevel: speechSum / Math.max(1, voicedCount),
  };
}
