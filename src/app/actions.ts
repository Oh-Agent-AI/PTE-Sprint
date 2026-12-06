import { createSession } from '../exam-core/session';
import type { ExamMode, TestKind } from '../exam-core/types';
import type { ItemType } from '../exams/pte-academic/spec';
import { db } from '../storage/db';
import { buildBlueprint } from './blueprints';
import { seenQuestionIds } from './services';
import { sessionTimeScale } from '../debug/settings';

export interface StartTestOpts {
  kind: TestKind;
  mode: ExamMode;
  counts?: Partial<Record<ItemType, number>>;
  requireUnseen?: boolean;
  title?: string;
  questionIds?: { id: string; type: ItemType }[];
}

export async function createTest(userId: string, opts: StartTestOpts): Promise<{ sessionId: string | null; shortfall: Partial<Record<ItemType, number>> }> {
  const seen = await seenQuestionIds();
  const { blueprint, shortfall } = buildBlueprint({ kind: opts.kind, counts: opts.counts ?? {}, seen, requireUnseen: opts.requireUnseen, title: opts.title, questionIds: opts.questionIds });
  if (blueprint.items.length === 0) return { sessionId: null, shortfall };
  const s = createSession(blueprint, opts.mode, userId, Date.now(), { timeScale: sessionTimeScale() });
  await db.saveSession(s);
  return { sessionId: s.id, shortfall };
}

export const PRESETS = {
  diagnostic: { kind: 'diagnostic', mode: 'strict', counts: { RA: 2, RS: 3, WFD: 3 }, title: '入门诊断（RA / RS / WFD）' },
  mini_mock: { kind: 'mini_mock', mode: 'strict', counts: { RA: 3, RS: 4, WFD: 4 }, title: '小型模拟（3 题型，非完整 PTE 模考）' },
  stage_test: { kind: 'retest', mode: 'strict', counts: { RA: 2, RS: 3, WFD: 3 }, requireUnseen: true, title: '阶段测试（未见题）' },
} satisfies Record<string, StartTestOpts>;
