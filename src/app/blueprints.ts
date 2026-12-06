import { pickQuestions } from '../exams/pte-academic/bank';
import { WFD_BLOCK_MS_PER_ITEM, type ItemType } from '../exams/pte-academic/spec';
import { newId } from '../exam-core/ids';
import type { Blueprint, BlueprintItem, TestKind } from '../exam-core/types';

export interface BlueprintRequest {
  kind: TestKind;
  counts: Partial<Record<ItemType, number>>;
  seen: ReadonlySet<string>;
  requireUnseen?: boolean;
  title?: string;
  /** Specific questions to include (e.g. review re-practice of the original item). */
  questionIds?: { id: string; type: ItemType }[];
}

const ORDER: ItemType[] = ['RA', 'RS', 'WFD'];
const TITLES: Record<TestKind, string> = {
  diagnostic: '入门诊断', type_timed: '题型限时测试', mini_mock: '小型模拟（3 题型）', retest: '独立复测（未见题）', practice: '练习',
};

export function buildBlueprint(req: BlueprintRequest): { blueprint: Blueprint; shortfall: Partial<Record<ItemType, number>> } {
  const items: BlueprintItem[] = [];
  const shortfall: Partial<Record<ItemType, number>> = {};
  if (req.questionIds?.length) {
    for (const q of req.questionIds) items.push({ index: items.length, questionId: q.id, questionVersion: 1, type: q.type });
  } else {
    for (const t of ORDER) {
      const n = req.counts[t] ?? 0;
      if (!n) continue;
      const { items: qs } = pickQuestions(t, n, req.seen, { requireUnseen: req.requireUnseen });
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
    },
    shortfall,
  };
}
