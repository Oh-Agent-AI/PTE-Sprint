import { BANK_VERSION, findQuestion, pickQuestions, type ExposureIndex, type Pool } from '../exams/pte-academic/bank';
import { WFD_BLOCK_MS_PER_ITEM, type ItemType } from '../exams/pte-academic/spec';
import { newId } from '../exam-core/ids';
import type { AssessmentTag, Blueprint, BlueprintItem, TestKind } from '../exam-core/types';
import { fnv1a, stableStringify } from '../content/hash';

export interface BlueprintRequest {
  kind: TestKind;
  counts: Partial<Record<ItemType, number>>;
  exposure: ExposureIndex;
  requireUnseen?: boolean;
  title?: string;
  /** Specific questions to include (e.g. review re-practice of the original item). */
  questionIds?: { id: string; type: ItemType }[];
  /** Pool to draw from. Strict tests use the reserved assessment pool; practice uses the learning pool. */
  pool: Pool;
  /** Restrict to a difficulty band (RS protocol). */
  band?: string;
  assessment?: AssessmentTag;
}

const ORDER: ItemType[] = ['RA', 'RS', 'WFD'];
const TITLES: Record<TestKind, string> = {
  diagnostic: '入门诊断', type_timed: '题型限时测试', mini_mock: '小型模拟（3 题型）', retest: '独立复测（未见题）', practice: '练习', baseline: 'RS 基线测评',
};

/** Paper lock: hash over item id + version + text hash + asset hash, in order. */
export function paperHash(items: BlueprintItem[]): string {
  return fnv1a(stableStringify(items.map((i) => { const q = findQuestion(i.questionId); return [i.questionId, i.questionVersion, q?.textHash ?? null, q?.assetHash ?? null]; })));
}

/** Verify a frozen paper before start: every item must exist at the frozen version and match the hash (TST-02). */
export function verifyPaper(bp: Blueprint): string[] {
  const problems: string[] = [];
  for (const i of bp.items) {
    const q = findQuestion(i.questionId);
    if (!q) problems.push(`missing_item:${i.questionId}`);
    else if (q.version !== i.questionVersion) problems.push(`version_changed:${i.questionId}`);
  }
  if (bp.paperHash && bp.paperHash !== paperHash(bp.items)) problems.push('paper_hash_mismatch');
  return problems;
}

export function buildBlueprint(req: BlueprintRequest): { blueprint: Blueprint; shortfall: Partial<Record<ItemType, number>> } {
  const items: BlueprintItem[] = [];
  const shortfall: Partial<Record<ItemType, number>> = {};
  if (req.questionIds?.length) {
    for (const q of req.questionIds) items.push({ index: items.length, questionId: q.id, questionVersion: findQuestion(q.id)?.version ?? 1, type: q.type });
  } else {
    for (const t of ORDER) {
      const n = req.counts[t] ?? 0;
      if (!n) continue;
      const { items: qs } = pickQuestions(t, n, req.exposure, { pool: req.pool, requireUnseen: req.requireUnseen, band: req.band });
      if (qs.length < n) shortfall[t] = n - qs.length;
      for (const q of qs) items.push({ index: items.length, questionId: q.id, questionVersion: q.version, type: t });
    }
  }
  const wfdCount = items.filter((i) => i.type === 'WFD').length;
  return {
    blueprint: {
      id: newId('bp'),
      title: req.title ?? TITLES[req.kind],
      kind: req.kind,
      items,
      wfdBlockMs: wfdCount ? wfdCount * WFD_BLOCK_MS_PER_ITEM : undefined,
      bankVersion: BANK_VERSION,
      pool: req.questionIds?.length ? (findQuestion(req.questionIds[0].id)?.pool ?? req.pool) : req.pool,
      paperHash: paperHash(items),
      assessment: req.assessment,
    },
    shortfall,
  };
}
