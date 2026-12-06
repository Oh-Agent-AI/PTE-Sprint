/**
 * Fixed local RS course "长句复述：抓住句尾意群" (M2 §07 20-minute example). Uses learning-pool items only.
 *
 * Steps & branches (thresholds are trial parameters, see config/trial.ts):
 *  evidence → listen (contrast pair) ─┬─ ≥ 2/2 → chunk
 *                                    └─ < 2/2 → weakform (short-phrase discrimination) → chunk
 *  chunk (recall with 3 cue words) → fade (shadow with alignment) → transfer (new sentence, original speed, text hidden)
 *  transfer ─┬─ ordered match ≥ 0.8 → wrapup
 *            └─ < 0.8 → remodel (listen to the model again, explain why) → wrapup
 *  recapture: microphone check / re-record when the learner's evidence was silent or ASR-unreliable
 *  supplement: deterministic short diagnosis when a branch cannot decide
 */
import type { LessonDefinition } from './lesson';
import { LESSON_SCHEMA_VERSION } from './lesson';

export const RS_COURSE_ID = 'lesson-rs-chunk-ending';
export const RS_COURSE_VERSION = 1;
export const COURSE_GENERATOR_VERSION = 'fixed-template-rs-v1';

export function rsChunkCourse(opts: { generic: boolean; minutes?: number }): LessonDefinition {
  const scale = (opts.minutes ?? 20) / 20;
  const m = (x: number) => Math.max(1, Math.round(x * scale));
  return {
    id: opts.generic ? `${RS_COURSE_ID}-generic` : RS_COURSE_ID,
    version: RS_COURSE_VERSION,
    schemaVersion: LESSON_SCHEMA_VERSION,
    title: opts.generic ? '通用练习 · 长句复述：抓住句尾意群' : '长句复述：抓住句尾意群',
    objective: '在 12–16 词的长句中完整复述句尾意群（介词短语、时间地点状语）。',
    skillId: 'speaking.content',
    targetMinutes: opts.minutes ?? 20,
    contentRefs: ['lrs-001', 'lrs-002', 'lrs-003', 'lrs-005', 'lrs-009'],
    entryStepId: 'evidence',
    supplementStepId: 'supplement',
    generatorVersion: COURSE_GENERATOR_VERSION,
    generic: opts.generic,
    steps: [
      { id: 'evidence', kind: 'explanation', title: '1 · 看证据', minutes: m(2), why: '先确认问题出在哪里：转录显示句尾意群缺失。', doneWhen: '回放并确认观察', next: 'listen',
        params: { mode: 'evidence', strategy: '长句复述常见的失分是句尾的介词短语。先听辨，再按意群记忆。' },
        branches: [{ when: { metric: 'needs_recapture', op: '>=', value: 1 }, next: 'recapture', reason: '你的作答录音无声或识别不可靠，先检查麦克风并补录一句。' }] },
      { id: 'recapture', kind: 'shadowing', title: '1b · 麦克风检查与补采', minutes: m(2), why: '证据不可靠时，先保证录音与识别正常，再判断问题。', doneWhen: '录一句并得到可用转录', next: 'listen', requires: ['mic'],
        params: { itemId: 'lrs-004', showText: true, purpose: 'recapture' } },
      { id: 'listen', kind: 'listen_choice', title: '2 · 听辨对照', minutes: m(3), why: '区分相似的句尾短语，确认是“没听清”还是“没记住”。', doneWhen: '两组对照都作答', requires: ['audio'],
        params: { pairs: [
          { itemId: 'lrs-001', options: ['at the end of the semester', 'at the beginning of the semester'], answer: 0 },
          { itemId: 'lrs-002', options: ['at the end of the semester', 'at the beginning of the semester'], answer: 1 },
        ] },
        branches: [
          { when: { metric: 'listen_correct_ratio', op: '>=', value: 1 }, next: 'chunk', reason: '对照听辨全部正确：问题更可能在记忆长度，进入意群策略。' },
          { when: { metric: 'listen_correct_ratio', op: '<', value: 1 }, next: 'weakform', reason: '对照听辨有误：先练短语辨识与弱读。' },
        ] },
      { id: 'weakform', kind: 'partial_dictation', title: '2b · 短语辨识与弱读', minutes: m(3), why: '句尾的 “at the / of the” 常被弱读，先把它们听出来。', doneWhen: '补全句尾短语', next: 'chunk', requires: ['audio'],
        params: { itemId: 'lrs-003', prefix: 'The lab reports must be handed in', answer: 'at the end of the month' } },
      { id: 'chunk', kind: 'chunking', title: '3 · 意群示范', minutes: m(4), why: '把长句切成 3 个意群，用提示词回忆，再去掉提示。', doneWhen: '用 3 个提示词复述', next: 'fade', requires: ['audio'],
        params: { itemId: 'lrs-001', chunks: ['The research results', 'will be published', 'at the end of the semester'], cues: ['results', 'published', 'end'] } },
      { id: 'fade', kind: 'shadowing', title: '4 · 辅助渐退：跟读', minutes: m(4), why: '先看文本跟读，确认每个意群都说出。', doneWhen: '跟读一句并查看对齐', next: 'transfer', requires: ['mic', 'audio'],
        params: { itemId: 'lrs-005', showText: true, purpose: 'shadow' } },
      { id: 'transfer', kind: 'shadowing', title: '4b · 新句复述（隐藏文本、原速）', minutes: m(4), why: '换一句没练过的学习句，检验策略能否迁移。', doneWhen: '原速、隐藏文本复述一次', requires: ['mic', 'audio'],
        params: { itemId: 'lrs-009', showText: false, purpose: 'transfer' },
        branches: [
          { when: { metric: 'ordered_match', op: '>=', value: 0.8 }, next: 'wrapup', reason: '新句复述有序匹配率达到 80%：进入收束。' },
          { when: { metric: 'ordered_match', op: '<', value: 0.8 }, next: 'remodel', reason: '新句仍有遗漏：回听示范，再看一次意群切分。' },
        ] },
      { id: 'remodel', kind: 'chunking', title: '4c · 回听示范', minutes: m(2), why: '持续遗漏时，回到示范再练一次意群。', doneWhen: '用提示词复述', next: 'wrapup', requires: ['audio'],
        params: { itemId: 'lrs-009', chunks: ['You should check your email regularly', 'for changes', 'to the exam schedule'], cues: ['email', 'changes', 'schedule'] } },
      { id: 'supplement', kind: 'quiz', title: '补充诊断', minutes: m(1), why: '无法判断分支时，用一道题确定下一步。', doneWhen: '作答', next: 'chunk',
        params: { question: '你复述长句时，句尾最常出现的情况是？', options: ['听到了但说的时候忘了', '没听清句尾', '说的时候卡住了'], answer: -1 } },
      { id: 'wrapup', kind: 'flashcard', title: '5 · 收束', minutes: m(3), why: '把一条可重复使用的策略存成闪卡，并说明复测要验证什么。', doneWhen: '自评闪卡', next: 'handoff',
        params: { front: '复述长句时，句尾意群怎么记？', back: '把句子切成 3 段，每段抓 1 个实词（如 results / published / end），先说主干，句尾短语整体记。' } },
      { id: 'handoff', kind: 'handoff', title: '下一步：独立复测', minutes: 0, why: '课程内的进步只是训练证据；能力是否改善，要在未见过的 RS 新题上用严格模式验证。', doneWhen: '查看复测说明', next: 'END',
        params: {} },
    ],
  };
}
