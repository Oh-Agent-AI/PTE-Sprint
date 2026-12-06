import { useEffect, useState } from 'react';
import { asrStatus, isDesktop, type AsrStatus } from '../audio/nativeAsr';
import { asrAvailable } from '../audio/asr';
import { ttsAvailable } from '../audio/tts';
import { useApp } from '../app/store';
import { OFFICIAL_SPEC_VERSION } from '../exams/pte-academic/spec';
import { EVALUATOR_VERSION, RUBRIC_VERSIONS } from '../assessment/score';
import type { ExamEvent } from '../exam-core/types';
import { db } from '../storage/db';
import { BANK_VERSION, poolInventory, emptyExposure } from '../exams/pte-academic/bank';
import { trialConfig } from '../config/trial';
import { EVIDENCE_POLICY_VERSION } from '../evidence/policy';
import { getDebug, onDebugChange, setDebug } from './settings';

/** Live exam state published by ExamPlayer while debug is on. */
export const debugBus = {
  session: null as unknown,
  listeners: new Set<() => void>(),
  publish(s: unknown) { this.session = s; this.listeners.forEach((l) => l()); },
};

export function useDebug() {
  const [, bump] = useState(0);
  useEffect(() => onDebugChange(() => bump((x) => x + 1)), []);
  return getDebug();
}

type Tab = 'env' | 'exam' | 'events' | 'outcome' | 'store';

export function DebugPanel() {
  const dbg = useDebug();
  const app = useApp();
  const [open, setOpenState] = useState(() => { try { return localStorage.getItem('pte-sprint.debug.open') !== '0'; } catch { return true; } });
  const setOpen = (v: boolean) => { setOpenState(v); try { localStorage.setItem('pte-sprint.debug.open', v ? '1' : '0'); } catch { /* ignore */ } };
  const [tab, setTab] = useState<Tab>('env');
  const [asr, setAsr] = useState<AsrStatus | null>(null);
  const [live, setLive] = useState<unknown>(debugBus.session);
  const [events, setEvents] = useState<ExamEvent[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});

  useEffect(() => { void asrStatus().then(setAsr); }, []);
  // Reserve layout space while the panel is docked open, so it never covers page content.
  const docked = dbg.enabled && dbg.panel && open;
  useEffect(() => {
    document.body.classList.toggle('debug-docked', docked);
    return () => document.body.classList.remove('debug-docked');
  }, [docked]);
  useEffect(() => {
    const l = () => setLive(debugBus.session);
    debugBus.listeners.add(l);
    return () => { debugBus.listeners.delete(l); };
  }, []);
  const sid = app.route.name === 'exam' ? app.route.sessionId : app.route.name === 'review' ? app.route.sessionId : undefined;
  useEffect(() => {
    if (tab !== 'events' || !sid) return;
    let alive = true;
    const load = () => db.listEvents(sid).then((e) => alive && setEvents(e));
    void load();
    const t = setInterval(load, 1000);
    return () => { alive = false; clearInterval(t); };
  }, [tab, sid]);
  useEffect(() => {
    if (tab !== 'store') return;
    void (async () => {
      const recs = await db.listRecordings();
      setCounts({ sessions: app.sessions.length, outcomes: app.allOutcomes.length, reviews: app.reviews.length, sprints: app.sprints.length, recordings: recs.length });
    })();
  }, [tab, app]);

  if (!dbg.enabled || !dbg.panel) return null;
  const sessionOutcomes = sid ? app.allOutcomes.filter((o) => o.session_id === sid) : app.allOutcomes.slice(-5);

  const copy = (v: unknown) => { void navigator.clipboard?.writeText(JSON.stringify(v, null, 2)); };

  return (
    <div className={`debug-panel ${open ? '' : 'collapsed'}`}>
      <div className="debug-head">
        <strong>DEBUG</strong>
        {open && <span className="small">{isDesktop() ? 'desktop' : 'web'} · {app.route.name}</span>}
        <div className="spacer" />
        {open && <label className="small">计时×
          <select value={dbg.timeScale} onChange={(e) => setDebug({ timeScale: Number(e.target.value) })}>
            <option value={1}>1（真实）</option><option value={0.25}>0.25</option><option value={0.1}>0.1</option>
          </select>
        </label>}
        <button className="ghost" title={open ? '收起' : '展开'} onClick={() => setOpen(!open)}>{open ? '⇥' : '⇤'}</button>
        <button className="ghost" title="关闭面板（保留调试模式）" onClick={() => setDebug({ panel: false })}>×</button>
      </div>
      {open && (
        <>
          <div className="debug-tabs">
            {(['env', 'exam', 'events', 'outcome', 'store'] as Tab[]).map((t) => (
              <button key={t} className={tab === t ? 'active' : ''} onClick={() => setTab(t)}>{t}</button>
            ))}
          </div>
          <div className="debug-body">
            {tab === 'env' && (
              <pre>{JSON.stringify({
                platform: isDesktop() ? 'tauri' : 'browser',
                userAgent: navigator.userAgent,
                specVersion: OFFICIAL_SPEC_VERSION,
                evaluator: EVALUATOR_VERSION,
                rubrics: RUBRIC_VERSIONS,
                tts: ttsAvailable(),
                webSpeechRecognition: asrAvailable(),
                nativeAsr: asr,
                mediaDevices: !!navigator.mediaDevices?.getUserMedia,
                timeScaleForNewSessions: dbg.timeScale,
                bankVersion: BANK_VERSION,
                evidencePolicy: EVIDENCE_POLICY_VERSION,
                trial: trialConfig(),
                assessmentInventory: poolInventory(emptyExposure()),
                skillEvidenceRows: app.skillEvidence.length,
              }, null, 2)}</pre>
            )}
            {tab === 'exam' && (live ? (
              <>
                <button className="ghost small" onClick={() => copy(live)}>复制 JSON</button>
                <pre>{JSON.stringify(summarizeSession(live), null, 2)}</pre>
              </>
            ) : <p className="small muted">没有进行中的考试。</p>)}
            {tab === 'events' && (sid ? (
              <div className="timeline">
                {events.map((e) => <div key={e.event_id}>#{e.sequence} +{(e.monotonic_ms / 1000).toFixed(1)}s {e.type} {Object.keys(e.payload).length ? JSON.stringify(e.payload) : ''}</div>)}
              </div>
            ) : <p className="small muted">进入考试或报告页面查看事件流。</p>)}
            {tab === 'outcome' && (
              <>
                <button className="ghost small" onClick={() => copy(sessionOutcomes)}>复制 JSON</button>
                <pre>{JSON.stringify(sessionOutcomes.map((o) => ({ q: o.question_id, rev: o.revision, status: o.verification_status, score: o.practice_score, conf: o.confidence, metrics: Object.fromEntries(o.metrics.map((m) => [m.key, m.value ?? m.note])), errors: o.errors.map((e) => e.code) })), null, 2)}</pre>
              </>
            )}
            {tab === 'store' && (
              <>
                <pre>{JSON.stringify(counts, null, 2)}</pre>
                <p className="small muted">导入 / 导出 / 清空在「我的 → 数据与隐私」。</p>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function summarizeSession(s: unknown) {
  const x = s as Record<string, unknown> & { answers: Record<string, { questionId: string; answer: unknown; answeringMs: number }>; blueprint: { items: unknown[] } };
  return {
    id: x.id, mode: x.mode, status: x.status, phase: x.phase, currentIndex: x.currentIndex, total: x.blueprint.items.length,
    phaseDeadlineIn: typeof x.phaseDeadline === 'number' ? `${((x.phaseDeadline - Date.now()) / 1000).toFixed(1)}s` : null,
    wfdBlockDeadlineIn: typeof x.wfdBlockDeadline === 'number' ? `${((x.wfdBlockDeadline - Date.now()) / 1000).toFixed(1)}s` : null,
    timeScale: x.timeScale ?? 1, comparable: x.comparable, anomalies: x.anomalies, sequence: x.sequence,
    answers: Object.fromEntries(Object.entries(x.answers).map(([k, a]) => [k, { q: a.questionId, ms: a.answeringMs, answer: a.answer }])),
    drafts: x.drafts,
  };
}
