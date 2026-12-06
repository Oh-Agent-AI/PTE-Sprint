import { createSession } from '../exam-core/session';
import type { AssessmentTag, ExamMode, TestKind } from '../exam-core/types';
import type { ItemType } from '../exams/pte-academic/spec';
import type { Pool } from '../exams/pte-academic/bank';
import { db } from '../storage/db';
import { buildBlueprint } from './blueprints';
import { exposureIndex } from './services';
import { sessionTimeScale } from '../debug/settings';
import { testHooks } from '../testing/hooks';

export interface StartTestOpts {
  kind: TestKind;
  mode: ExamMode;
  counts?: Partial<Record<ItemType, number>>;
  requireUnseen?: boolean;
  title?: string;
  questionIds?: { id: string; type: ItemType }[];
  /** Defaults: strict → assessment pool, practice → learning pool. */
  pool?: Pool;
  band?: string;
  assessment?: AssessmentTag;
  /** Refuse to create a paper with fewer items than requested (independent retests: "缺少可比新题"). */
  requireFull?: boolean;
}

export async function createTest(userId: string, opts: StartTestOpts): Promise<{ sessionId: string | null; shortfall: Partial<Record<ItemType, number>> }> {
  const exposure = await exposureIndex();
  const pool: Pool = opts.pool ?? (opts.mode === 'strict' ? 'assessment' : 'learning');
  const { blueprint, shortfall } = buildBlueprint({ kind: opts.kind, counts: opts.counts ?? {}, exposure, requireUnseen: opts.requireUnseen, title: opts.title, questionIds: opts.questionIds, pool, band: opts.band, assessment: opts.assessment });
  if (blueprint.items.length === 0) return { sessionId: null, shortfall };
  if (opts.requireFull && Object.keys(shortfall).length) return { sessionId: null, shortfall };
  const s = createSession(blueprint, opts.mode, userId, Date.now(), { timeScale: sessionTimeScale() });
  if (testHooks()) s.synthetic = true;
  await db.createSession(s);
  return { sessionId: s.id, shortfall };
}

export const PRESETS = {
  diagnostic: { kind: 'diagnostic', mode: 'strict', counts: { RA: 2, RS: 3, WFD: 3 }, title: '入门诊断（RA / RS / WFD）' },
  quick_diagnostic: { kind: 'diagnostic', mode: 'strict', counts: { RA: 1, RS: 2, WFD: 2 }, title: '快速诊断（约 5 分钟，局部采样）' },
  mini_mock: { kind: 'mini_mock', mode: 'strict', counts: { RA: 3, RS: 4, WFD: 4 }, title: '小型模拟（3 题型，非完整 PTE 模考）' },
  stage_test: { kind: 'retest', mode: 'strict', counts: { RA: 2, RS: 3, WFD: 3 }, requireUnseen: true, title: '阶段测试（未见题）' },
} satisfies Record<string, StartTestOpts>;
