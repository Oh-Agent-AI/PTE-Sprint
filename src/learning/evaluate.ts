/** Deterministic lesson step evaluator (no LLM). Spoken steps use the same ordered-match metric as the exam. */
import type { Evaluator } from './lesson';
import { orderedMatch } from '../assessment/ordered';
import { getQuestion } from '../exams/pte-academic/bank';
import { normTokens } from '../content/hash';

export const evaluateStep: Evaluator = (step, response): ReturnType<Evaluator> => {
  const p = step.params as Record<string, unknown>;
  switch (step.kind) {
    case 'explanation': {
      const recapture = response.needsRecapture ? 1 : 0;
      return { metrics: { needs_recapture: recapture }, feedback: recapture ? '先确认录音和识别正常。' : '已确认观察。' };
    }
    case 'listen_choice': {
      const pairs = p.pairs as { answer: number }[];
      const ans = (response.answers as number[]) ?? [];
      const correct = pairs.filter((x, i) => ans[i] === x.answer).length;
      return { metrics: { listen_correct: correct, listen_correct_ratio: correct / pairs.length }, feedback: `对照听辨 ${correct}/${pairs.length} 正确。` };
    }
    case 'partial_dictation': {
      const want = normTokens(String(p.answer));
      const got = normTokens(String(response.text ?? ''));
      const hit = want.filter((w, i) => got[i] === w).length;
      return { metrics: { dictation_ratio: hit / want.length }, feedback: hit === want.length ? '句尾短语完整。' : `参考：${String(p.answer)}` };
    }
    case 'chunking':
    case 'shadowing': {
      const text = String(response.transcript ?? '').trim();
      if (!text) return { metrics: {}, feedback: '没有得到可用的转录（可改为键入你说的内容，标记为自查），请重试本步。', retry: true };
      const ref = getQuestion(String(p.itemId)).text;
      const om = orderedMatch(ref, text);
      const chunks = (p.chunks as string[] | undefined) ?? [];
      const endHit = chunks.length ? orderedMatch(chunks.at(-1)!, text).ratio : orderedMatch(ref.split(' ').slice(-5).join(' '), text).ratio;
      return { metrics: { ordered_match: om.ratio, ending_chunk: endHit, inserted: om.inserted }, feedback: `有序匹配 ${Math.round(om.ratio * 100)}%，句尾意群 ${Math.round(endHit * 100)}%（训练指标，不计入能力验收）。` };
    }
    case 'quiz': {
      const choice = Number(response.choice ?? -1);
      return { metrics: { quiz_choice: choice }, feedback: '已记录。' };
    }
    case 'flashcard': {
      const self = Number(response.selfRating ?? 0);
      return { metrics: { self_rating: self }, feedback: self >= 2 ? '下次复习：3 天后。' : '下次复习：明天。' };
    }
    case 'handoff':
      return { metrics: {}, feedback: '课程完成。' };
  }
};
