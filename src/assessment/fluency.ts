/**
 * Fluency from two independent signals:
 *  (a) acoustic: long silent gaps (≥0.6s) between voiced frames (analyzeSamples), onset latency;
 *  (b) recognizer word timing: speech rate (words/s) and "stretched" words. SpeechAnalyzer absorbs silence into the
 *      preceding word's duration, so a word lasting much longer than its length predicts marks a hesitation.
 * Calibrated on scripts/bench (80 native-voice readings): stretch residual p99 = 0.23s, max 0.37s; rate 2.2–4.5 wps.
 *
 * Limits (stated in UI): the recognizer silently drops fillers ("um") and repetitions ("the the"),
 * so those cannot be detected; this is not a pronunciation measure.
 */
import type { AudioAnalysis } from './score';

export interface WordTiming { w: string; t: number; d: number }

export const STRETCH_THRESHOLD_S = 0.45;
export const RATE_OK: [number, number] = [2.0, 4.6];

export function expectedWordDuration(word: string): number {
  return 0.12 + 0.065 * word.replace(/[^a-zA-Z]/g, '').length;
}

export interface FluencyResult {
  /** 0..1 internal index. */
  index: number;
  rateWps: number | null;
  hesitations: { word: string; extraS: number; atBoundary: boolean }[];
  acousticPauses: number;
  onsetMs: number | null;
  components: { key: string; penalty: number; why: string }[];
}

export function assessFluency(audio: AudioAnalysis, words?: WordTiming[]): FluencyResult {
  const components: FluencyResult['components'] = [];
  const onset = audio.onsetMs ?? 0;
  if (onset > 1500) components.push({ key: 'onset', penalty: Math.min(0.3, (onset - 1500) / 4000), why: `开口延迟 ${(onset / 1000).toFixed(1)}s` });

  let rate: number | null = null;
  const hesitations: FluencyResult['hesitations'] = [];
  if (words && words.length >= 4 && words.some((w) => w.d > 0)) {
    const span = words[words.length - 1].t + words[words.length - 1].d - words[0].t;
    if (span > 0) rate = words.length / span;
    for (let i = 0; i < words.length - 1; i++) {
      const w = words[i];
      // Include any explicit gap to the next word too.
      const gap = Math.max(0, words[i + 1].t - (w.t + w.d));
      const extra = w.d + gap - expectedWordDuration(w.w);
      if (extra > STRETCH_THRESHOLD_S) hesitations.push({ word: w.w.replace(/[.,;:!?]+$/, ''), extraS: Math.round(extra * 100) / 100, atBoundary: /[.,;:!?]$/.test(w.w) });
    }
  }
  // Use the stronger of the two pause signals so one pause is not counted twice.
  const midPhrase = hesitations.filter((h) => !h.atBoundary).length;
  const pauseCount = Math.max(audio.longPauses, hesitations.length);
  const boundaryShare = hesitations.length ? hesitations.filter((h) => h.atBoundary).length / hesitations.length : 0;
  if (pauseCount) {
    // Pauses at punctuation are natural phrasing: half penalty.
    const per = 0.12 * (1 - 0.5 * boundaryShare);
    components.push({ key: 'pauses', penalty: Math.min(0.5, pauseCount * per), why: `${pauseCount} 处明显停顿${midPhrase ? `（${midPhrase} 处在意群中间）` : ''}` });
  }
  if (rate != null) {
    if (rate < RATE_OK[0]) components.push({ key: 'rate_slow', penalty: Math.min(0.3, (RATE_OK[0] - rate) * 0.25), why: `语速偏慢（${rate.toFixed(1)} 词/秒）` });
    else if (rate > RATE_OK[1]) components.push({ key: 'rate_fast', penalty: Math.min(0.2, (rate - RATE_OK[1]) * 0.15), why: `语速过快（${rate.toFixed(1)} 词/秒），可能影响清晰度` });
  }
  const index = Math.max(0, Math.min(1, 1 - components.reduce((a, c) => a + c.penalty, 0)));
  return { index, rateWps: rate, hesitations, acousticPauses: audio.longPauses, onsetMs: audio.onsetMs, components };
}
