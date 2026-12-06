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
const DB_VERSION = 1;
const STORES = ['kv', 'sessions', 'events', 'outcomes', 'recordings', 'reviews', 'sprints'] as const;
type StoreName = (typeof STORES)[number];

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

export const db = {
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

  saveRecording: (id: string, blob: Blob, meta: { sessionId: string; attemptId: string; mime: string; createdAt: number }) =>
    put('recordings', { id, blob, ...meta }),
  getRecording: (id: string) => get<{ id: string; blob: Blob; mime: string; sessionId: string; attemptId: string; createdAt: number }>('recordings', id),
  listRecordings: () => all<{ id: string; blob: Blob; mime: string; sessionId: string; attemptId: string; createdAt: number }>('recordings'),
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
    const out: Record<string, unknown> = { exportedAt: new Date().toISOString(), format: EXPORT_FORMAT, includesAudio: !!opts.includeAudio };
    for (const s of STORES) {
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
