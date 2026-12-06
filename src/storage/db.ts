/**
 * Local-first persistence (IndexedDB). Single-user desktop build: all data stays on the device.
 * Events and outcomes are append-only; sessions are upserted on every transition so a crash
 * can resume with the original absolute deadlines.
 */
import type { ExamEvent, ExamSession } from '../exam-core/types';
import type { VerifiedOutcome } from '../assessment/types';
import type { ReviewItem } from '../review/items';
import type { Goal, Sprint } from '../sprint/engine';

const DB_NAME = 'pte-sprint';
/** v2 (M2 hardening): exposures, receipts, assessment plans, sprint outcomes, study kits, artifacts, lessons, coach runs. */
const DB_VERSION = 2;
const STORES = ['kv', 'sessions', 'events', 'outcomes', 'recordings', 'reviews', 'sprints',
  'exposures', 'receipts', 'plans', 'sprintOutcomes', 'kits', 'artifacts', 'lessonRuns', 'coachRuns'] as const;
type StoreName = (typeof STORES)[number];

/**
 * First exposure of an item to this learner (M2 §08). Keyed by question id; first write wins, so later
 * sessions can never re-gain "unseen" status for the item, its family or its fingerprint.
 */
export interface ExposureRecord {
  id: string;               // question id
  questionId: string;
  questionVersion: number;
  familyId: string;
  textHash: string;
  pool: 'assessment' | 'learning' | 'unknown';
  channel: 'exam_strict' | 'exam_practice' | 'lesson' | 'study_kit' | 'question_bank' | 'legacy' | 'import';
  sourceId: string;         // session / lesson run / kit id
  sequence: number;
  firstExposedAt: number;
}

/** Persisted result of an idempotent command: replaying the same requestId returns this. */
export interface CommandReceipt {
  id: string;               // requestId
  command: string;
  aggregateId: string;
  newRevision: number | null;
  status: 'ok' | 'rejected';
  reasonCode: string | null;
  resultRef: string | null;
  at: number;
}

export interface StoredRecording { id: string; blob: Blob; mime: string; sessionId: string; attemptId: string; createdAt: number; state?: 'temp' | 'bound' }

/** Single-window lease for a running exam session (M2 §08: one valid session per device/window). */
export interface SessionLease { key: string; sessionId: string; holder: string; renewedAt: number }
export const LEASE_MS = 8_000;
/** A device check older than this no longer unlocks a strict exam (hypothesis, configurable later). */
export const DEVICE_CHECK_FRESH_MS = 7 * 86_400_000;

export class CommitConflict extends Error {
  constructor(public code: 'revision_conflict' | 'lease_held' | 'recording_missing' | 'session_missing', detail = '') { super(`${code}${detail ? `: ${detail}` : ''}`); }
}

let dbPromise: Promise<IDBDatabase> | null = null;

export function openDb(factory: IDBFactory = indexedDB): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = factory.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) {
        if (db.objectStoreNames.contains(s)) continue;
        const keyPath = s === 'kv' ? 'key' : s === 'events' ? 'event_id' : 'id';
        const store = db.createObjectStore(s, { keyPath });
        if (s === 'events') store.createIndex('session', 'session_id');
        if (s === 'outcomes') store.createIndex('attempt', 'attempt_id');
        if (s === 'sprintOutcomes') store.createIndex('plan', 'planId');
        if (s === 'lessonRuns') store.createIndex('definition', 'definitionId');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

export function resetDbHandle() { dbPromise = null; }

function tx<T>(store: StoreName, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const r = fn(s);
    let result: T;
    if (r) r.onsuccess = () => { result = r.result; };
    t.oncomplete = () => resolve(result);
    const fail = () => reject(r?.error ?? t.error ?? new Error(`IndexedDB ${store} transaction failed`));
    t.onerror = fail;
    t.onabort = fail;
  }));
}

/** Multi-store transaction with callback-style body (IndexedDB transactions must not await foreign promises). */
function txMulti<T>(stores: StoreName[], mode: IDBTransactionMode, body: (t: IDBTransaction, done: (v: T) => void, abort: (e: Error) => void) => void): Promise<T> {
  return openDb().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(stores, mode);
    let result: T;
    let failure: Error | null = null;
    t.oncomplete = () => (failure ? reject(failure) : resolve(result));
    t.onerror = (e) => { e.preventDefault?.(); };
    t.onabort = () => reject(failure ?? t.error ?? new Error('IndexedDB transaction aborted'));
    try {
      body(t, (v) => { result = v; }, (e) => { failure = e; try { t.abort(); } catch { /* already finished */ } });
    } catch (e) { failure = e instanceof Error ? e : new Error(String(e)); try { t.abort(); } catch { /* ignore */ } }
  }));
}

const put = <T>(store: StoreName, value: T) => tx(store, 'readwrite', (s) => s.put(value)).then(() => undefined);
const get = <T>(store: StoreName, key: string) => tx<T | undefined>(store, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
const all = <T>(store: StoreName) => tx<T[]>(store, 'readonly', (s) => s.getAll() as IDBRequest<T[]>);
const del = (store: StoreName, key: string) => tx(store, 'readwrite', (s) => s.delete(key)).then(() => undefined);

export const EXPORT_FORMAT = 'pte-sprint-export-v1';

export interface ImportReport { added: Record<string, number>; skipped: Record<string, number>; recordingsWithoutAudio: number }

export function validateExport(data: unknown): Record<string, unknown[]> {
  if (!data || typeof data !== 'object') throw new Error('文件不是有效的 JSON 对象');
  const d = data as Record<string, unknown>;
  if (d.format !== EXPORT_FORMAT) throw new Error(`不支持的导出格式：${String(d.format)}（需要 ${EXPORT_FORMAT}）`);
  for (const s of STORES) if (d[s] != null && !Array.isArray(d[s])) throw new Error(`字段 ${s} 不是数组`);
  const sessions = (d.sessions ?? []) as { id?: unknown; blueprint?: unknown; answers?: unknown }[];
  for (const x of sessions) if (typeof x.id !== 'string' || !x.blueprint || typeof x.answers !== 'object') throw new Error('sessions 记录结构不完整');
  return d as Record<string, unknown[]>;
}

async function blobToBase64(b: Blob): Promise<string> {
  const bytes = new Uint8Array(await b.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

function base64ToBlob(b64: string, mime: string): Blob {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: mime });
}

export interface Profile {
  key: 'profile';
  userId: string;
  createdAt: number;
  onboarded: boolean;
  goal: Goal;
  priorScores: { overall: number; speaking: number; writing: number; reading: number; listening: number; date: string; source: 'official' }[];
  deviceCheck: { passedAt: number; inputLabel: string; outputOk: boolean } | null;
  recordingConsent: boolean;
  uiLanguage: 'zh' | 'en';
}

export interface CommitInput {
  session: ExamSession;
  events: ExamEvent[];
  /** Revision the caller read; the commit fails if storage moved on (another window, a stale queue). */
  expectedRevision: number;
  /** Lease holder id of the calling window (strict and practice sessions alike). */
  holder: string;
  exposures?: ExposureRecord[];
}

export const db = {
  /**
   * Atomic exam transition (H4): session snapshot + events + first exposures + recording binding in one IndexedDB
   * transaction, guarded by the stored revision and the window lease. Nothing is written on conflict; the UI must
   * not show a transition as saved before this resolves.
   */
  commitTransition(input: CommitInput): Promise<ExamSession> {
    const now = Date.now();
    return txMulti<ExamSession>(['sessions', 'events', 'exposures', 'recordings', 'kv'], 'readwrite', (t, done, abort) => {
      const sessions = t.objectStore('sessions');
      const kv = t.objectStore('kv');
      const leaseKey = `lease:${input.session.id}`;
      const rg = sessions.get(input.session.id);
      rg.onsuccess = () => {
        const stored = rg.result as ExamSession | undefined;
        if (!stored) { abort(new CommitConflict('session_missing')); return; }
        const rev = stored.revision ?? 0;
        if (rev !== input.expectedRevision) { abort(new CommitConflict('revision_conflict', `stored ${rev}, expected ${input.expectedRevision}`)); return; }
        const rl = kv.get(leaseKey);
        rl.onsuccess = () => {
          const lease = rl.result as SessionLease | undefined;
          if (lease && lease.holder !== input.holder && now - lease.renewedAt < LEASE_MS) { abort(new CommitConflict('lease_held')); return; }
          kv.put({ key: leaseKey, sessionId: input.session.id, holder: input.holder, renewedAt: now } satisfies SessionLease);
          // Bind recordings referenced by newly submitted answers (temp → bound). A missing recording aborts the commit.
          const fresh = Object.values(input.session.answers).filter((a) => !stored.answers[a.itemIndex] && a.answer.kind === 'audio' && a.answer.recordingId);
          const recs = t.objectStore('recordings');
          let pending = fresh.length;
          const finish = () => {
            const next: ExamSession = { ...input.session, revision: rev + 1 };
            sessions.put(next);
            const ev = t.objectStore('events');
            for (const e of input.events) ev.put(e);
            const ex = t.objectStore('exposures');
            for (const x of input.exposures ?? []) {
              const r = ex.get(x.id);
              r.onsuccess = () => { if (!r.result) ex.put(x); };
            }
            done(next);
          };
          if (pending === 0) { finish(); return; }
          let failed = false;
          for (const a of fresh) {
            const id = (a.answer as { recordingId: string }).recordingId;
            const r = recs.get(id);
            r.onsuccess = () => {
              if (failed) return;
              const rec = r.result as StoredRecording | undefined;
              if (!rec || rec.attemptId !== a.attempt_id) { failed = true; abort(new CommitConflict('recording_missing', id)); return; }
              if (rec.state !== 'bound') recs.put({ ...rec, state: 'bound' });
              if (--pending === 0) finish();
            };
          }
        };
      };
    });
  },

  /** Acquire or renew the lease for a session. Returns false when another live window holds it. */
  acquireLease(sessionId: string, holder: string, opts: { force?: boolean } = {}): Promise<boolean> {
    const now = Date.now();
    return txMulti<boolean>(['kv'], 'readwrite', (t, done) => {
      const kv = t.objectStore('kv');
      const key = `lease:${sessionId}`;
      const r = kv.get(key);
      r.onsuccess = () => {
        const lease = r.result as SessionLease | undefined;
        if (!opts.force && lease && lease.holder !== holder && now - lease.renewedAt < LEASE_MS) { done(false); return; }
        kv.put({ key, sessionId, holder, renewedAt: now } satisfies SessionLease);
        done(true);
      };
    });
  },
  releaseLease: (sessionId: string, holder: string) => txMulti<void>(['kv'], 'readwrite', (t, done) => {
    const kv = t.objectStore('kv');
    const r = kv.get(`lease:${sessionId}`);
    r.onsuccess = () => { if ((r.result as SessionLease | undefined)?.holder === holder) kv.delete(`lease:${sessionId}`); done(undefined); };
  }),

  /** Create a session (paper locked). Fails if the id exists. */
  createSession: (s: ExamSession) => tx('sessions', 'readwrite', (st) => st.add({ ...s, revision: s.revision ?? 0 })).then(() => undefined),

  listExposures: () => all<ExposureRecord>('exposures'),
  /** First write wins. */
  addExposures: (xs: ExposureRecord[]) => xs.length === 0 ? Promise.resolve() : txMulti<void>(['exposures'], 'readwrite', (t, done) => {
    const st = t.objectStore('exposures');
    for (const x of xs) { const r = st.get(x.id); r.onsuccess = () => { if (!r.result) st.put(x); }; }
    done(undefined);
  }),

  getReceipt: (id: string) => get<CommandReceipt>('receipts', id),
  listReceipts: () => all<CommandReceipt>('receipts'),
  /** Store a receipt only if none exists for the request id; returns the persisted one (replay-safe). */
  putReceiptOnce: (r: CommandReceipt) => txMulti<CommandReceipt>(['receipts'], 'readwrite', (t, done) => {
    const st = t.objectStore('receipts');
    const g = st.get(r.id);
    g.onsuccess = () => { if (g.result) done(g.result as CommandReceipt); else { st.put(r); done(r); } };
  }),

  /** Generic access for M2 stores (plans, sprint outcomes, kits, artifacts, lesson runs, coach runs). */
  putRow: <T extends { id: string }>(store: 'plans' | 'sprintOutcomes' | 'kits' | 'artifacts' | 'lessonRuns' | 'coachRuns', row: T) => put(store, row),
  addRow: <T extends { id: string }>(store: 'sprintOutcomes', row: T) => tx(store, 'readwrite', (s) => s.add(row)).then(() => undefined),
  getRow: <T>(store: 'plans' | 'sprintOutcomes' | 'kits' | 'artifacts' | 'lessonRuns' | 'coachRuns', id: string) => get<T>(store, id),
  listRows: <T>(store: 'plans' | 'sprintOutcomes' | 'kits' | 'artifacts' | 'lessonRuns' | 'coachRuns') => all<T>(store),
  /** Optimistic write for revisioned aggregates (lesson runs, kits): fails when the stored revision differs. */
  putIfRevision<T extends { id: string; revision: number }>(store: 'lessonRuns' | 'kits' | 'coachRuns', row: T, expectedRevision: number): Promise<T> {
    return txMulti<T>([store], 'readwrite', (t, done, abort) => {
      const st = t.objectStore(store);
      const g = st.get(row.id);
      g.onsuccess = () => {
        const cur = g.result as T | undefined;
        if ((cur?.revision ?? 0) !== expectedRevision && cur) { abort(new CommitConflict('revision_conflict', `${store} ${row.id}`)); return; }
        const next = { ...row, revision: expectedRevision + 1 };
        st.put(next);
        done(next);
      };
    });
  },

  getProfile: () => get<Profile>('kv', 'profile'),
  saveProfile: (p: Profile) => put('kv', p),

  saveSession: (s: ExamSession) => put('sessions', s),
  getSession: (id: string) => get<ExamSession>('sessions', id),
  listSessions: () => all<ExamSession>('sessions').then((xs) => xs.sort((a, b) => b.createdAt - a.createdAt)),

  /** Append events; event_id is the key so re-appending the same event is a no-op (dedupe). */
  appendEvents: (events: ExamEvent[]) => events.length === 0 ? Promise.resolve() : openDb().then((d) => new Promise<void>((resolve, reject) => {
    const t = d.transaction('events', 'readwrite');
    const s = t.objectStore('events');
    for (const e of events) s.put(e);
    t.oncomplete = () => resolve();
    t.onerror = () => reject(t.error);
  })),
  listEvents: (sessionId: string) => openDb().then((d) => new Promise<ExamEvent[]>((resolve, reject) => {
    const r = d.transaction('events', 'readonly').objectStore('events').index('session').getAll(sessionId);
    r.onsuccess = () => resolve((r.result as ExamEvent[]).sort((a, b) => a.sequence - b.sequence));
    r.onerror = () => reject(r.error);
  })),

  /** Outcomes are append-only: re-scoring stores a new revision, never overwrites. */
  addOutcome: (o: VerifiedOutcome) => tx('outcomes', 'readwrite', (s) => s.add(o)).then(() => undefined),
  listOutcomes: () => all<VerifiedOutcome>('outcomes'),

  /**
   * Media is written before the answer that references it, as a `temp` record; commitTransition binds it in the
   * same transaction as the submit. `reconcile()` collects temp records nobody bound (crash between the two).
   */
  saveRecording: (id: string, blob: Blob, meta: { sessionId: string; attemptId: string; mime: string; createdAt: number; state?: 'temp' | 'bound' }) =>
    put('recordings', { id, blob, state: 'temp', ...meta }),
  getRecording: (id: string) => get<StoredRecording>('recordings', id),
  listRecordings: () => all<StoredRecording>('recordings'),
  listRecordingIds: () => openDb().then((d) => new Promise<string[]>((resolve, reject) => {
    const r = d.transaction('recordings', 'readonly').objectStore('recordings').getAllKeys();
    r.onsuccess = () => resolve(r.result as string[]);
    r.onerror = () => reject(r.error);
  })),
  deleteRecording: (id: string) => del('recordings', id),

  saveReview: (r: ReviewItem) => put('reviews', r),
  listReviews: () => all<ReviewItem>('reviews'),

  saveSprint: (s: Sprint) => put('sprints', s),
  listSprints: () => all<Sprint>('sprints').then((xs) => xs.sort((a, b) => b.createdAt - a.createdAt)),

  /**
   * Export everything as JSON. With `includeAudio`, recordings are embedded as base64 so the file can be
   * imported on another device (desktop ↔ web). Without it, only recording metadata is exported.
   */
  async exportAll(opts: { includeAudio?: boolean } = {}): Promise<Record<string, unknown>> {
    const out: Record<string, unknown> = {
      exportedAt: new Date().toISOString(), format: EXPORT_FORMAT, includesAudio: !!opts.includeAudio,
      manifest: { schema: DB_VERSION, stores: STORES, note: 'Learner records only. Reserved assessment-pool item texts and answers are never exported.' },
    };
    for (const s of STORES) {
      if (s === 'kv') { out[s] = (await all<{ key: string }>('kv')).filter((r) => r.key === 'profile'); continue; }
      if (s === 'recordings') {
        const recs = await all<{ id: string; blob: Blob; mime: string; sessionId: string; attemptId: string; createdAt: number }>('recordings');
        out[s] = await Promise.all(recs.map(async ({ id, blob, mime, sessionId, attemptId, createdAt }) => ({
          id, mime, sessionId, attemptId, createdAt, ...(opts.includeAudio ? { audioBase64: await blobToBase64(blob) } : {}),
        })));
      } else out[s] = await all(s);
    }
    return out;
  },

  /**
   * Import an export file. `merge` keeps existing records and adds/overwrites by id;
   * `replace` wipes local data first. Outcomes stay append-only: existing ids are never overwritten.
   */
  async importAll(data: unknown, mode: 'merge' | 'replace'): Promise<ImportReport> {
    const d = validateExport(data);
    if (mode === 'replace') await this.wipe();
    const report: ImportReport = { added: {}, skipped: {}, recordingsWithoutAudio: 0 };
    const existingOutcomes = new Set((await all<VerifiedOutcome>('outcomes')).map((o) => o.id));
    for (const s of STORES) {
      const rows = (d[s] ?? []) as Record<string, unknown>[];
      let added = 0, skipped = 0;
      for (const row of rows) {
        if (s === 'outcomes' && existingOutcomes.has(row.id as string)) { skipped++; continue; }
        if (s === 'sprintOutcomes' && (await get('sprintOutcomes', row.id as string))) { skipped++; continue; }
        if (s === 'exposures') {
          // Keep the earliest known exposure: importing can never restore an item's first-seen status.
          const cur = await get<ExposureRecord>('exposures', row.id as string);
          if (cur && cur.firstExposedAt <= (row.firstExposedAt as number)) { skipped++; continue; }
        }
        if (s === 'recordings') {
          if (typeof row.audioBase64 !== 'string') { report.recordingsWithoutAudio++; skipped++; continue; }
          const { audioBase64, ...meta } = row as { audioBase64: string; mime: string } & Record<string, unknown>;
          await put('recordings', { ...meta, blob: base64ToBlob(audioBase64, meta.mime) });
        } else if (s === 'kv') {
          // Only the profile is imported from kv.
          if (row.key !== 'profile') { skipped++; continue; }
          await put('kv', row);
        } else {
          await put(s, row);
        }
        added++;
      }
      report.added[s] = added;
      report.skipped[s] = skipped;
    }
    return report;
  },

  async deleteAllRecordings(): Promise<number> {
    const recs = await all<{ id: string }>('recordings');
    for (const r of recs) await del('recordings', r.id);
    return recs.length;
  },

  async wipe(): Promise<void> {
    for (const s of STORES) await tx(s, 'readwrite', (st) => st.clear());
  },
};
