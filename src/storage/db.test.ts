import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { db } from './db';
import type { ExamEvent } from '../exam-core/types';

const ev = (id: string, seq: number): ExamEvent => ({ event_id: id, session_id: 's1', attempt_id: null, sequence: seq, type: 'exam.started', occurred_at: 0, monotonic_ms: 0, payload_version: 1, payload: {} });

describe('local store', () => {
  it('dedupes events by event_id and returns them ordered', async () => {
    await db.appendEvents([ev('e2', 2), ev('e1', 1)]);
    await db.appendEvents([ev('e1', 1)]);
    const list = await db.listEvents('s1');
    expect(list.map((e) => e.event_id)).toEqual(['e1', 'e2']);
  });
  it('outcomes are append-only', async () => {
    const o = { id: 'o1', attempt_id: 'a', session_id: 's', question_id: 'q', item_type: 'WFD', revision: 1, evidence_refs: [], metrics: [], practice_score: 1, rubric_version: 'r', evaluator_version: 'e', confidence: 'high' as const, verification_status: 'verified' as const, invalid_reason: null, errors: [], created_at: 0 };
    await db.addOutcome(o);
    await expect(db.addOutcome({ ...o, practice_score: 0 })).rejects.toBeTruthy();
    expect((await db.listOutcomes())[0].practice_score).toBe(1);
  });
});

describe('export / import', () => {
  it('round-trips data including audio, and keeps outcomes append-only on merge', async () => {
    await db.wipe();
    await db.saveRecording('rec1', new Blob([new Uint8Array([1, 2, 3, 250])], { type: 'audio/webm' }), { sessionId: 's1', attemptId: 'a1', mime: 'audio/webm', createdAt: 1 });
    const base = { id: 'oX', attempt_id: 'a1', session_id: 's1', question_id: 'rs-001@v1', item_type: 'RS', revision: 1, evidence_refs: [], metrics: [], practice_score: 0.5, rubric_version: 'r', evaluator_version: 'e', confidence: 'medium' as const, verification_status: 'verified' as const, invalid_reason: null, errors: [], created_at: 0 };
    await db.addOutcome(base);
    const dump = JSON.parse(JSON.stringify(await db.exportAll({ includeAudio: true })));
    await db.wipe();
    const rep = await db.importAll(dump, 'merge');
    expect(rep.added.recordings).toBe(1);
    const rec = await db.getRecording('rec1');
    expect([...new Uint8Array(await rec!.blob.arrayBuffer())]).toEqual([1, 2, 3, 250]);
    // Second merge: outcome id already exists → skipped, not overwritten.
    dump.outcomes[0].practice_score = 0.99;
    const rep2 = await db.importAll(dump, 'merge');
    expect(rep2.skipped.outcomes).toBe(1);
    expect((await db.listOutcomes())[0].practice_score).toBe(0.5);
  });
  it('rejects foreign files', async () => {
    await expect(db.importAll({ format: 'other' }, 'merge')).rejects.toThrow('不支持的导出格式');
  });
});
