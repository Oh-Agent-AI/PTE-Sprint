import { useMemo, useRef, useState } from 'react';
import { useApp, pct } from '../app/store';
import { prioritize } from '../sprint/engine';
import { SKILL_LABELS } from '../exams/pte-academic/spec';
import { makeCoach, startLesson } from '../app/study';
import { CARD_ZH, type CardStatus } from '../coach/tools';

interface Card { id: string; title: string; status: CardStatus; detail?: string; action?: { label: string; run: () => void } }

/**
 * AI Coach panel (M2 §06). Context = current page, active sprint/plan, target skill, available minutes.
 * Every action is a controlled tool call with a visible card; "已保存" only after a persisted receipt.
 * Not rendered during exams; the executor also refuses calls while a strict session runs.
 */
export function Coach() {
  const app = useApp();
  const [cards, setCards] = useState<Card[]>([]);
  const [minutes, setMinutes] = useState(20);
  const strictRef = useRef(false);
  strictRef.current = app.sessions.some((s) => s.status === 'in_progress' && s.mode === 'strict' && s.startedAt != null);
  const coach = useMemo(() => app.profile && makeCoach({
    ownerId: app.profile.userId, workspaceId: 'ws-default', strictExamActive: () => strictRef.current,
    goal: () => app.profile?.goal ?? null, sprint: () => app.sprint,
  }), [app.profile?.userId, app.sprint?.id, app.route.name]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!app.profile || !coach) return null;
  const pri = prioritize(app.profile.goal, app.skills, app.reviews, new Date()).slice(0, 2);
  const rs = app.skillEvidence.filter((e) => e.metricId === 'rs.ordered_match' && e.applicability.diagnosis).slice(-3);

  const upsert = (c: Card) => setCards((cs) => [c, ...cs.filter((x) => x.id !== c.id)].slice(0, 5));
  const teachMe = async () => {
    const id = `teach-${Date.now()}`;
    const g = coach.open({ page: app.route.name, evidenceIds: rs.map((e) => e.id) }, ['get_attempt_evidence', 'diagnose_skill', 'create_lesson', 'create_study_note']);
    if ('refused' in g) { upsert({ id, title: '教练不可用', status: 'failed', detail: '严格考试进行中，教练已关闭。' }); return; }
    upsert({ id: `${id}-r`, title: '读取作答证据', status: 'preparing' });
    const ev = await coach.call({ tool: 'get_attempt_evidence', requestId: `${id}-ev`, args: { limit: 3 } });
    const rows = (ev.data as unknown[] | undefined) ?? [];
    upsert({ id: `${id}-r`, title: `读取了 ${rows.length} 份作答`, status: rows.length ? 'available' : 'partial', detail: rows.length ? '仅读取本人证据摘要；测评题原文不进入教练上下文。' : '没有可用证据，将使用通用课程。', action: rows.length ? { label: '查看证据', run: () => app.go({ name: 'review' }) } : undefined });
    upsert({ id: `${id}-l`, title: `课程候选 · ${minutes} 分钟`, status: 'preparing' });
    const les = await coach.call({ tool: 'create_lesson', requestId: `${id}-les`, args: { minutes } });
    const d = les.data as { kitId: string; definitionId: string; title: string; steps: number } | undefined;
    if (!d) { upsert({ id: `${id}-l`, title: '课程候选生成失败', status: 'failed', detail: les.error }); return; }
    upsert({
      id: `${id}-l`, title: d.title, status: les.status, detail: `${d.steps} 个步骤 · 可暂停 · 回执 ${les.receipt.id.slice(-6)}`,
      action: { label: '开始课程', run: async () => { const run = await startLesson({ ownerId: app.profile!.userId, definitionId: d.definitionId, kitId: d.kitId, sprintId: app.sprint?.id ?? null }); app.go({ name: 'lesson', runId: run.id }); } },
    });
  };
  const proposeNext = async () => {
    const id = `next-${Date.now()}`;
    const g = coach.open({ page: app.route.name, evidenceIds: [] }, ['get_verified_outcome', 'propose_next_sprint']);
    if ('refused' in g) { upsert({ id, title: '教练不可用', status: 'failed' }); return; }
    upsert({ id, title: '下一轮计划候选', status: 'preparing' });
    const r = await coach.call({ tool: 'propose_next_sprint', requestId: id, args: {} });
    upsert({ id, title: '下一轮计划候选', status: r.status === 'saved' ? 'available' : r.status, detail: r.status === 'failed' ? r.error : '已生成候选预览；确认前不会生效。', action: { label: '去概览确认', run: () => { void app.refresh(); app.go({ name: 'today' }); } } });
  };

  return (
    <aside className="coach col" aria-label="AI 教练">
      <h2>AI 教练</h2>
      <div className="small muted">当前页面：{app.route.name} · {app.sprint?.goalText ?? '未设阶段目标'}</div>
      <div className="col" style={{ gap: 6 }}>
        <label className="small row">我有 <select value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>{[10, 15, 20, 25].map((m) => <option key={m} value={m}>{m}</option>)}</select> 分钟</label>
        <button className="primary" onClick={teachMe}>带我练长句（RS）</button>
        {app.sprint && <button onClick={proposeNext}>根据复测结果起草下一轮</button>}
      </div>
      {cards.map((c) => (
        <div key={c.id} className="tool-card col">
          <div className="row"><span className={`badge ${c.status === 'saved' || c.status === 'available' ? 'ok' : c.status === 'failed' ? 'bad' : c.status === 'partial' ? 'warn' : ''}`}>{CARD_ZH[c.status]}</span><strong className="small">{c.title}</strong></div>
          {c.detail && <div className="small muted">{c.detail}</div>}
          {c.action && <div><button className="ghost" onClick={c.action.run}>{c.action.label}</button></div>}
        </div>
      ))}
      <div className="col" style={{ gap: 6 }}>
        <strong className="small">依据</strong>
        {rs.length ? <span className="small">最近 {rs.length} 题 RS 有序内容匹配 {rs.map((e) => pct(e.value)).join(' / ')}</span> : <span className="small muted">还没有 RS 证据。</span>}
        {pri.map((p) => <div key={p.skill} className="small"><strong>{SKILL_LABELS[p.skill]}</strong><div className="muted">{p.reason}</div></div>)}
      </div>
      <div className="notice small" style={{ marginTop: 'auto' }}>教练只生成诊断、教学和计划候选；计划由你确认后才生效。严格测试中教练完全关闭。本地模式不上传录音。</div>
    </aside>
  );
}
