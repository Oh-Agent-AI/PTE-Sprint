import { useState } from 'react';
import { useApp } from '../../app/store';
import { db, type ImportReport } from '../../storage/db';
import { useDebug } from '../../debug/DebugPanel';
import { setDebug } from '../../debug/settings';
import { isDesktop } from '../../audio/nativeAsr';

export function ProfilePage() {
  const app = useApp();
  const p = app.profile!;
  const [goal, setGoal] = useState(p.goal);
  const [msg, setMsg] = useState<string | null>(null);

  const save = async () => { await app.saveProfile({ ...p, goal }); setMsg('目标已保存。新目标只影响之后生成的计划草稿。'); };
  const dbg = useDebug();
  const [includeAudio, setIncludeAudio] = useState(true);
  const [importMode, setImportMode] = useState<'merge' | 'replace'>('merge');
  const [report, setReport] = useState<ImportReport | null>(null);
  const importData = async (file: File) => {
    try {
      const data = JSON.parse(await file.text());
      if (importMode === 'replace' && !confirm('“替换”会先删除本机全部数据，再导入文件内容。确定？')) return;
      const r = await db.importAll(data, importMode);
      setReport(r);
      setMsg(`导入完成${r.recordingsWithoutAudio ? `；${r.recordingsWithoutAudio} 段录音只有元数据（导出时未包含音频），无法回放` : ''}。`);
      await app.refresh();
    } catch (e) {
      setMsg(`导入失败：${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const exportData = async () => {
    const data = await db.exportAll({ includeAudio });
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `pte-sprint-export-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  const delRecordings = async () => {
    if (!confirm('删除所有录音？作答记录和评分会保留，但无法再回放。此操作不可撤销。')) return;
    const n = await db.deleteAllRecordings();
    setMsg(`已删除 ${n} 段录音。`);
    await app.refresh();
  };
  const wipe = async () => {
    if (!confirm('删除本机全部 PTE Sprint 数据（目标、作答、录音、计划）？此操作不可撤销。')) return;
    await db.wipe();
    location.reload();
  };

  return (
    <div className="main" style={{ maxWidth: 820 }}>
      <h1>我的</h1>
      {msg && <div className="notice info section">{msg}</div>}
      <div className="card col section">
        <h2>目标</h2>
        <div className="row">
          {(['overall', 'speaking', 'writing', 'reading', 'listening'] as const).map((k) => (
            <label key={k} className="row" style={{ gap: 4 }}>{k}<input type="number" min={10} max={90} value={goal[k]} onChange={(e) => setGoal({ ...goal, [k]: Number(e.target.value) })} style={{ width: 64 }} /></label>
          ))}
        </div>
        <div className="row">
          考试日 <input type="date" value={goal.examDate ?? ''} onChange={(e) => setGoal({ ...goal, examDate: e.target.value || null })} />
          每日 <input type="number" min={10} max={180} value={goal.dailyMinutes} onChange={(e) => setGoal({ ...goal, dailyMinutes: Number(e.target.value) })} style={{ width: 64 }} /> 分钟
        </div>
        <div><button className="primary" onClick={save}>保存目标</button></div>
      </div>
      <div className="card col section">
        <h2>官方成绩</h2>
        {p.priorScores.length === 0 ? <p className="muted">未录入。</p> : p.priorScores.map((s, i) => (
          <div key={i}>Overall {s.overall} · S {s.speaking} · W {s.writing} · R {s.reading} · L {s.listening} <span className="small muted">（{s.date || '日期未填'} · 来源：用户录入的官方成绩）</span></div>
        ))}
        <p className="small muted">官方成绩与本产品练习指标永远分开展示。</p>
      </div>
      <div className="card col section">
        <h2>设备</h2>
        <p>{p.deviceCheck ? `已通过 · ${p.deviceCheck.inputLabel} · ${new Date(p.deviceCheck.passedAt).toLocaleString()}` : '尚未通过设备检测'}</p>
        <div><button onClick={() => app.go({ name: 'device' })}>重新检测</button></div>
      </div>
      <div className="card col section">
        <h2>数据与隐私</h2>
        <p className="small">所有数据（含录音）仅保存在本机，不上传任何服务器。录音只在口语题作答窗口内采集。</p>
        <div className="row">
          <button onClick={exportData}>导出我的数据（JSON）</button>
          <label className="row small" style={{ gap: 4 }}><input type="checkbox" checked={includeAudio} onChange={(e) => setIncludeAudio(e.target.checked)} />包含录音音频</label>
        </div>
        <div className="row">
          <label className="row" style={{ gap: 6 }}>
            <span>导入数据</span>
            <input type="file" accept="application/json,.json" onChange={(e) => { const f = e.target.files?.[0]; if (f) void importData(f); e.target.value = ''; }} />
          </label>
          <select value={importMode} onChange={(e) => setImportMode(e.target.value as 'merge' | 'replace')}>
            <option value="merge">合并（保留本机数据）</option>
            <option value="replace">替换（先清空本机）</option>
          </select>
        </div>
        {report && <pre className="small muted" style={{ margin: 0 }}>{Object.entries(report.added).filter(([, v]) => v).map(([k, v]) => `${k}: +${v}`).join('  ')}</pre>}
        <p className="small muted">可用于桌面版 ↔ 网页版之间迁移数据。评分记录只追加，导入不会覆盖已有评分版本。</p>
        <div className="row">
          <button className="danger" onClick={delRecordings}>删除全部录音</button>
          <button className="danger" onClick={wipe}>删除全部数据</button>
        </div>
      </div>
      <div className="card col section">
        <h2>调试</h2>
        <label className="row"><input type="checkbox" checked={dbg.enabled} onChange={(e) => setDebug({ enabled: e.target.checked, panel: true })} /> 开启调试模式（也可在网址后加 <code>?debug=1</code>）</label>
        {dbg.enabled && (
          <>
            <label className="row"><input type="checkbox" checked={dbg.panel} onChange={(e) => setDebug({ panel: e.target.checked })} /> 显示调试面板（状态机、事件流、评分 JSON、环境）</label>
            <div className="row">新考试的等待计时 ×
              <select value={dbg.timeScale} onChange={(e) => setDebug({ timeScale: Number(e.target.value) })}>
                <option value={1}>1（真实计时）</option><option value={0.25}>0.25</option><option value={0.1}>0.1（RA 准备 3.5 秒）</option>
              </select>
            </div>
            <p className="small muted">加速只缩短准备/倒计时/听写分区等待，不缩短录音窗口。加速的考试标记为“不可比”，不计入能力档案和错题本。</p>
          </>
        )}
        <p className="small muted">当前运行：{isDesktop() ? '桌面版（Tauri）' : '网页版'}</p>
      </div>
      <p className="small muted">PTE Sprint 是独立的备考练习工具，与 Pearson 无关联；练习指标不是官方成绩，也不保证提分或通过。</p>
    </div>
  );
}
