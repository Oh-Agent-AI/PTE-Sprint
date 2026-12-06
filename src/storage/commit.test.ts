import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommitConflict, db, LEASE_MS } from './db';
import * as rt from '../exam-core/session';
import type { Blueprint, ExamSession } from '../exam-core/types';
import { exposureRecords } from '../app/services';

const T0 = 1_000_000;
const bp: Blueprint = { id: 'bp', title: 't', kind: 'retest', pool: 'assessment', items: [{ index: 0, questionId: 'rs-013', questionVersion: 1, type: 'RS' }, { index: 1, questionId: 'rs-014', questionVersion: 1, type: 'RS' }] };

async function fresh(): Promise<ExamSession> {
  await db.wipe();
  const s = rt.createSession(bp, 'strict', 'u', T0);
  await db.createSession(s);
  return (await db.getSession(s.id))!;
}
async function commit(cur: ExamSession, tr: rt.Transition, holder = 'w1') {
  const idx = Object.keys(tr.session.exposedAt ?? {}).map(Number).filter((i) => cur.exposedAt?.[i] == null);
  return db.commitTransition({ session: tr.session, events: tr.events, expectedRevision: cur.revision ?? 0, holder, exposures: exposureRecords(tr.session, idx, tr.session.sequence) });
}

describe('H4 transactional commit', () => {
  beforeEach(async () => { await db.wipe(); });
  it('writes snapshot, events and exposure atomically and bumps revision', async () => {
    const s0 = await fresh();
    const s1 = await commit(s0, rt.start(s0, T0));
    expect(s1.revision).toBe(1);
    expect((await db.listEvents(s0.id)).map((e) => e.type)).toContain('item.exposed');
    expect((await db.listExposures()).map((x) => x.questionId)).toEqual(['rs-013']);
  });
  it('stale revision (second queue / second window) is rejected and nothing is written', async () => {
    const s0 = await fresh();
    await commit(s0, rt.start(s0, T0));
    const again = rt.start(s0, T0 + 5);
    await expect(commit(s0, again)).rejects.toBeInstanceOf(CommitConflict);
    expect((await db.listEvents(s0.id)).filter((e) => e.type === 'exam.started')).toHaveLength(1);
  });
  it('another live window holding the lease cannot commit', async () => {
    const s0 = await fresh();
    expect(await db.acquireLease(s0.id, 'w1')).toBe(true);
    expect(await db.acquireLease(s0.id, 'w2')).toBe(false);
    await expect(commit(s0, rt.start(s0, T0), 'w2')).rejects.toMatchObject({ code: 'lease_held' });
  });
  it('a crashed holder stops renewing: after LEASE_MS a reloaded window takes over and can commit', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const s0 = await fresh();
      expect(await db.acquireLease(s0.id, 'crashed')).toBe(true);
      expect(await db.acquireLease(s0.id, 'reloaded')).toBe(false);
      vi.setSystemTime(Date.now() + LEASE_MS + 1);
      expect(await db.acquireLease(s0.id, 'reloaded')).toBe(true);
      await expect(commit(s0, rt.start(s0, T0), 'reloaded')).resolves.toBeTruthy();
      expect(await db.acquireLease(s0.id, 'crashed')).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it('submit referencing a missing recording aborts; with the temp recording it binds it', async () => {
    let s = await fresh();
    s = await commit(s, rt.start(s, T0));
    s = await commit(s, rt.tick(s, T0 + 3000));
    s = await commit(s, rt.audioCompleted(s, T0 + 6000));
    const sub = rt.submit(s, 0, { kind: 'audio', recordingId: 'rec-x', durationMs: 3000, endedBy: 'silence' }, T0 + 9000);
    await expect(commit(s, sub)).rejects.toMatchObject({ code: 'recording_missing' });
    expect((await db.getSession(s.id))!.answers[0]).toBeUndefined();
    await db.saveRecording('rec-x', new Blob([new Uint8Array([1])]), { sessionId: s.id, attemptId: s.attemptIds[0], mime: 'audio/webm', createdAt: Date.now() });
    expect((await db.getRecording('rec-x'))!.state).toBe('temp');
    s = await commit(s, sub);
    expect(s.answers[0].answer).toMatchObject({ recordingId: 'rec-x' });
    expect((await db.getRecording('rec-x'))!.state).toBe('bound');
  });
  it('exposure: first write wins; import never restores first-seen status', async () => {
    await db.addExposures([{ id: 'rs-013', questionId: 'rs-013', questionVersion: 1, familyId: 'f', textHash: 'h', pool: 'assessment', channel: 'exam_strict', sourceId: 'A', sequence: 1, firstExposedAt: 10 }]);
    await db.addExposures([{ id: 'rs-013', questionId: 'rs-013', questionVersion: 1, familyId: 'f', textHash: 'h', pool: 'assessment', channel: 'exam_strict', sourceId: 'B', sequence: 1, firstExposedAt: 5 }]);
    expect((await db.listExposures())[0].sourceId).toBe('A');
    const dump = JSON.parse(JSON.stringify(await db.exportAll()));
    dump.exposures[0].firstExposedAt = 99; // a later-dated copy must not replace the earlier exposure
    await db.importAll(dump, 'merge');
    expect((await db.listExposures())[0].firstExposedAt).toBe(10);
  });
  it('receipts make a command replay-safe', async () => {
    const r1 = await db.putReceiptOnce({ id: 'req1', command: 'apply_sprint', aggregateId: 'sp', newRevision: 2, status: 'ok', reasonCode: null, resultRef: 'sp2', at: 1 });
    const r2 = await db.putReceiptOnce({ id: 'req1', command: 'apply_sprint', aggregateId: 'sp', newRevision: 3, status: 'ok', reasonCode: null, resultRef: 'sp3', at: 2 });
    expect(r2).toEqual(r1);
  });
  it('ordinary export never contains assessment-pool item texts', async () => {
    const s0 = await fresh();
    await commit(s0, rt.start(s0, T0));
    const txt = JSON.stringify(await db.exportAll());
    expect(txt).not.toContain('timetable will be posted');
  });
});
