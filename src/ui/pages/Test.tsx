import { useState } from 'react';
import { createTest, PRESETS, type StartTestOpts } from '../../app/actions';
import { fmtDate, pct, useApp } from '../../app/store';

export function Test() {
  const app = useApp();
  const [msg, setMsg] = useState<string | null>(null);
  const start = async (opts: StartTestOpts) => {
    if (opts.mode === 'strict' && !app.profile!.deviceCheck) { setMsg('严格测试需要先通过设备检测。'); return; }
    const { sessionId, shortfall } = await createTest(app.profile!.userId, opts);
    if (!sessionId) { setMsg('题库中没有足够的题目。'); return; }
    if (Object.keys(shortfall).length) setMsg(`部分题型未见题不足（${Object.entries(shortfall).map(([k, v]) => `${k} 少 ${v}`).join('，')}），已按实际题数出卷。`);
    app.go({ name: 'exam', sessionId });
  };
  const finished = app.sessions.filter((s) => s.status !== 'in_progress' || s.startedAt == null).filter((s) => s.startedAt != null);

  return (
    <div className="main">
      <h1>Test</h1>
      <p className="muted section">严格模式：计时不暂停、音频只播一次、不可重做、无 AI 提示。这些测试覆盖 RA / RS / WFD 三个题型，<strong>不是完整的 PTE 模考</strong>，也不输出 PTE 预测分。</p>
      {msg && <div className="notice section">{msg} <button className="ghost" onClick={() => setMsg(null)}>知道了</button></div>}
      {!app.profile!.deviceCheck && <div className="notice bad section">设备检测尚未通过。<button className="ghost" onClick={() => app.go({ name: 'device' })}>去检测</button></div>}
      <div className="grid3 section">
        <div className="card col"><h2>入门诊断</h2><p className="small muted">RA×2 · RS×3 · WFD×3，约 12 分钟。建立首份能力证据。</p><div><button className="primary" onClick={() => start(PRESETS.diagnostic)}>开始</button></div></div>
        <div className="card col"><h2>小型模拟</h2><p className="small muted">RA×3 · RS×4 · WFD×4，按题型规则连续作答。</p><div><button className="primary" onClick={() => start(PRESETS.mini_mock)}>开始</button></div></div>
        <div className="card col"><h2>独立复测</h2><p className="small muted">只使用你没做过的题目，用于验证能力迁移。</p><div><button className="primary" onClick={() => start(PRESETS.stage_test)}>开始</button></div></div>
        <div className="card col"><h2>设备检测</h2><p className="small muted">耳机、麦克风、录音回放。</p><div><button onClick={() => app.go({ name: 'device' })}>检测</button></div></div>
      </div>
      <div className="card">
        <h2>历史</h2>
        {finished.length === 0 ? <p className="muted">还没有完成的测试或练习。</p> : (
          <table>
            <thead><tr><th>时间</th><th>名称</th><th>模式</th><th>题数</th><th>平均练习分</th><th>状态</th></tr></thead>
            <tbody>
              {finished.map((s) => {
                const os = app.outcomes.filter((o) => o.session_id === s.id && o.practice_score != null);
                const avg = os.length ? os.reduce((a, o) => a + o.practice_score!, 0) / os.length : null;
                return (
                  <tr key={s.id} className="clickable" onClick={() => app.go({ name: 'review', sessionId: s.id })}>
                    <td>{fmtDate(s.startedAt)}</td><td>{s.blueprint.title}{s.timeScale ? <span className="badge warn" style={{ marginLeft: 6 }}>调试 ×{s.timeScale}</span> : null}</td><td>{s.mode === 'strict' ? '严格' : '练习'}</td>
                    <td>{Object.keys(s.answers).length}/{s.blueprint.items.length}</td><td>{pct(avg)}</td>
                    <td>{s.status === 'completed' ? (s.comparable ? <span className="badge ok">完成</span> : <span className="badge warn">完成·不可比</span>) : <span className="badge warn">{s.status}</span>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
