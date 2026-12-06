import { useState } from 'react';
import { createTest, PRESETS } from '../../app/actions';
import { pct, useApp } from '../../app/store';
import { applySprint, daysUntil, dayIndex, postponeTask, proposeSprint, sprintProgress, todaysTasks, updateTask, type Sprint, type SprintTask } from '../../sprint/engine';
import { db } from '../../storage/db';

export function Today() {
  const app = useApp();
  const [candidate, setCandidate] = useState<Sprint | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const p = app.profile!;
  const today = new Date();
  const left = daysUntil(p.goal.examDate, today);
  const hasBaseline = app.sessions.some((s) => s.status === 'completed' && s.mode === 'strict');

  const propose = () => setCandidate(proposeSprint({ goal: p.goal, skills: app.skills, reviews: app.reviews, today, previous: app.sprint, hasBaseline, now: Date.now() }));
  const confirm = async () => {
    if (!candidate) return;
    const applied = applySprint(candidate, Date.now());
    if (!applied) return;
    if (app.sprint) await db.saveSprint({ ...app.sprint, status: app.sprint.status === 'reviewing' ? 'completed' : 'cancelled' });
    await db.saveSprint(applied);
    setCandidate(null);
    await app.refresh();
  };

  const startTask = async (t: SprintTask) => {
    if (!app.sprint) return;
    if (t.kind === 'device_check') { app.go({ name: 'device' }); return; }
    if (t.kind === 'review') { app.go({ name: 'review' }); return; }
    const strictKinds = ['diagnostic', 'stage_test'];
    if (strictKinds.includes(t.kind) && !p.deviceCheck) { setMsg('请先完成设备检测，严格测试才能开始。'); return; }
    const opts = t.kind === 'diagnostic' ? PRESETS.diagnostic
      : t.kind === 'stage_test' ? PRESETS.stage_test
      : { kind: 'practice' as const, mode: 'practice' as const, counts: { [t.itemType!]: t.count ?? 3 }, title: t.title };
    const { sessionId, shortfall } = await createTest(p.userId, opts);
    if (!sessionId) { setMsg('题库中没有足够的未见题。'); return; }
    if (Object.keys(shortfall).length) setMsg(`未见题不足：${JSON.stringify(shortfall)}，已按实际可用题数出卷。`);
    app.go({ name: 'exam', sessionId, taskRef: { sprintId: app.sprint.id, taskId: t.id } });
  };

  const mark = async (t: SprintTask, patch: Partial<SprintTask> | 'postpone') => {
    if (!app.sprint) return;
    const s = patch === 'postpone' ? postponeTask(app.sprint, t.id) : updateTask(app.sprint, t.id, patch);
    await db.saveSprint(s);
    await app.refresh();
  };

  const tasks = app.sprint ? todaysTasks(app.sprint, today) : [];
  const prog = app.sprint ? sprintProgress(app.sprint) : null;
  const due = app.reviews.filter((r) => r.status === 'due' || r.status === 'diagnosed').length;

  return (
    <div className="main">
      <div className="row section">
        <div>
          <h1>Today</h1>
          <div className="muted">
            目标总分 {p.goal.overall} · {left == null ? '考试日期未定' : left >= 0 ? `距离考试 ${left} 天` : '考试日期已过'} · 每日 {p.goal.dailyMinutes} 分钟
          </div>
        </div>
        <div className="spacer" />
        {!p.deviceCheck && <button onClick={() => app.go({ name: 'device' })}>完成设备检测</button>}
      </div>

      {msg && <div className="notice section">{msg} <button className="ghost" onClick={() => setMsg(null)}>知道了</button></div>}
      {!hasBaseline && <div className="notice info section">还没有基线测评，能力数据不足。你可以直接练习，但建议先完成 12 分钟的入门诊断。</div>}

      {!app.sprint && !candidate && (
        <div className="card section col">
          <h2>开始你的第一个 Sprint</h2>
          <p className="muted">根据目标、考试日期、可用时间和已有证据生成一份计划草稿。确认后才会生效。</p>
          <div><button className="primary" onClick={propose}>生成计划草稿</button></div>
        </div>
      )}

      {candidate && (
        <div className="card section col">
          <div className="row"><h2>计划草稿 v{candidate.version}</h2><span className="badge warn">待确认</span></div>
          <div className="small">
            {candidate.rationale.map((r) => <div key={r}>• {r}</div>)}
          </div>
          <table>
            <thead><tr><th>天</th><th>任务</th><th>目的</th><th>时长</th><th>完成条件</th></tr></thead>
            <tbody>
              {candidate.tasks.map((t) => (
                <tr key={t.id}><td>Day {t.day + 1}</td><td>{t.title}</td><td className="small muted">{t.purpose}</td><td>{t.minutes} 分</td><td className="small">{t.doneCondition}</td></tr>
              ))}
            </tbody>
          </table>
          <div className="row">
            <button onClick={() => setCandidate(null)}>放弃</button>
            <button className="primary" onClick={confirm}>确认并开始</button>
            {app.sprint && <span className="small muted">确认后将替换当前计划的未来任务；已完成记录保留。</span>}
          </div>
        </div>
      )}

      {app.sprint && (
        <div className="grid2 section">
          <div className="card col">
            <div className="row">
              <h2>今日任务</h2>
              <span className="badge accent">Sprint v{app.sprint.version} · Day {Math.min(dayIndex(app.sprint, today) + 1, app.sprint.days)}/{app.sprint.days}</span>
              {app.sprint.status !== 'active' && <span className="badge warn">{app.sprint.status}</span>}
            </div>
            {tasks.length === 0 && <p className="muted">今天没有安排任务（休息日或计划已完成）。</p>}
            {tasks.map((t) => (
              <div key={t.id} className={`task ${t.status === 'done' ? 'done' : ''}`}>
                <div className="col" style={{ gap: 2, flex: 1 }}>
                  <div className="title"><strong>{t.title}</strong> <span className="small muted">· {t.minutes} 分钟</span>{t.day < dayIndex(app.sprint!, today) && <span className="badge warn" style={{ marginLeft: 6 }}>逾期</span>}</div>
                  <div className="small muted">{t.purpose}</div>
                </div>
                {t.status === 'todo' ? (
                  <>
                    <button className="primary" onClick={() => startTask(t)}>开始</button>
                    <button className="ghost" onClick={() => mark(t, 'postpone')}>延期</button>
                    <button className="ghost" onClick={() => mark(t, { status: 'skipped' })}>跳过</button>
                  </>
                ) : <span className="badge">{t.status === 'done' ? '已完成' : t.status === 'skipped' ? '已跳过' : t.status}</span>}
              </div>
            ))}
            {prog && <div><div className="small muted">本轮进度 {prog.done}/{prog.total}</div><div className="bar"><span style={{ width: `${(prog.done / Math.max(1, prog.total)) * 100}%` }} /></div></div>}
          </div>
          <div className="col">
            <div className="card col">
              <h2>下一场测试</h2>
              {(() => {
                const st = app.sprint!.tasks.find((t) => (t.kind === 'stage_test' || t.kind === 'diagnostic') && t.status === 'todo');
                return st ? <p>{st.title} · Day {st.day + 1}</p> : <p className="muted">本轮测试已完成。</p>;
              })()}
              {app.sprint.status === 'reviewing' && (
                <div className="col">
                  <div className="notice info">阶段测试已完成。查看复盘后生成下一轮计划。</div>
                  <div className="row"><button onClick={() => app.go({ name: 'review' })}>查看复盘</button><button className="primary" onClick={propose}>生成下一轮计划</button></div>
                </div>
              )}
            </div>
            <div className="card col">
              <h2>复习</h2>
              <p>{due > 0 ? `${due} 个错题待复习` : '暂无待复习错题'}</p>
              <div><button onClick={() => app.go({ name: 'review' })}>去复习</button></div>
            </div>
            <div className="card col">
              <h2>重新规划</h2>
              <p className="small muted">目标或时间变化后，可以生成新的计划草稿（不会改动已完成记录）。</p>
              <div><button onClick={propose}>生成新草稿</button></div>
            </div>
          </div>
        </div>
      )}

      <div className="card section">
        <h2>能力档案</h2>
        <table>
          <thead><tr><th>技能</th><th>估计（练习尺度）</th><th>证据</th><th>置信度</th><th>趋势</th></tr></thead>
          <tbody>
            {app.skills.map((s) => (
              <tr key={s.skill}>
                <td>{s.label}</td>
                <td>{s.estimate == null ? <span className="badge">unknown</span> : pct(s.estimate)}</td>
                <td>{s.evidenceCount}</td>
                <td>{s.confidence}</td>
                <td>{s.trend == null ? '—' : `${s.trend >= 0 ? '+' : ''}${Math.round(s.trend * 100)}%`}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="small muted" style={{ marginTop: 8 }}>估计值为本产品内部练习指标，不是 PTE 官方 10–90 分，也不是预测分。证据少于 3 条时显示 unknown。</p>
      </div>
    </div>
  );
}
