import { useEffect, useState } from 'react';
import { newId } from '../../exam-core/ids';
import { useApp } from '../../app/store';
import type { Profile } from '../../storage/db';

export function Onboarding() {
  const app = useApp();
  const [overall, setOverall] = useState(65);
  const [sub, setSub] = useState({ speaking: 65, writing: 65, reading: 65, listening: 65 });
  const [examDate, setExamDate] = useState('');
  const [unsure, setUnsure] = useState(false);
  const [minutes, setMinutes] = useState(30);
  const [rest, setRest] = useState<number[]>([]);
  const [consent, setConsent] = useState(false);
  const [prior, setPrior] = useState({ on: false, overall: 0, speaking: 0, writing: 0, reading: 0, listening: 0, date: '' });
  const [tz, setTz] = useState(Intl.DateTimeFormat().resolvedOptions().timeZone);
  // Keep a draft if the learner leaves the setup page (M2 §03).
  const DRAFT = 'pte-sprint.onboarding-draft';
  useEffect(() => { try { const d = JSON.parse(localStorage.getItem(DRAFT) ?? 'null'); if (d) { setOverall(d.overall); setSub(d.sub); setExamDate(d.examDate); setUnsure(d.unsure); setMinutes(d.minutes); setRest(d.rest); setTz(d.tz ?? tz); } } catch { /* ignore */ } }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { try { localStorage.setItem(DRAFT, JSON.stringify({ overall, sub, examDate, unsure, minutes, rest, tz })); } catch { /* ignore */ } }, [overall, sub, examDate, unsure, minutes, rest, tz]);

  const submit = async () => {
    const p: Profile = {
      key: 'profile', userId: newId('usr'), createdAt: Date.now(), onboarded: true,
      goal: { overall, ...sub, examDate: unsure || !examDate ? null : examDate, dailyMinutes: minutes, restDays: rest, timezone: tz },
      priorScores: prior.on && prior.overall ? [{ overall: prior.overall, speaking: prior.speaking, writing: prior.writing, reading: prior.reading, listening: prior.listening, date: prior.date, source: 'official' }] : [],
      deviceCheck: null, recordingConsent: consent, uiLanguage: 'zh',
    };
    await app.saveProfile(p);
    try { localStorage.removeItem(DRAFT); } catch { /* ignore */ }
    app.go({ name: 'device' });
  };

  const num = (v: number, set: (n: number) => void) => <input type="number" min={10} max={90} value={v} onChange={(e) => set(Number(e.target.value))} style={{ width: 70 }} />;
  const days = ['日', '一', '二', '三', '四', '五', '六'];

  return (
    <div className="main" style={{ maxWidth: 760, margin: '0 auto' }}>
      <h1>PTE Sprint</h1>
      <p className="muted">Learn. Test. Review. Repeat. — 先设定目标，再做设备检测和入门诊断。</p>
      <div className="card col section">
        <h2>1 · 目标（PTE Academic）</h2>
        <div className="row">总分目标 {num(overall, setOverall)}</div>
        <div className="row">
          {(['speaking', 'writing', 'reading', 'listening'] as const).map((k) => (
            <label key={k} className="row" style={{ gap: 4 }}>{({ speaking: '口语', writing: '写作', reading: '阅读', listening: '听力' })[k]} {num(sub[k], (n) => setSub({ ...sub, [k]: n }))}</label>
          ))}
        </div>
        <p className="small muted">请按你的院校/签证/职业要求自行填写；本产品不替你推断分数要求。</p>
      </div>
      <div className="card col section">
        <h2>2 · 时间</h2>
        <div className="row">
          计划考试日 <input type="date" value={examDate} disabled={unsure} onChange={(e) => setExamDate(e.target.value)} />
          <label className="row" style={{ gap: 4 }}><input type="checkbox" checked={unsure} onChange={(e) => setUnsure(e.target.checked)} /> 还不确定（日期可跳过）</label>
        </div>
        <label className="row">时区 <input value={tz} onChange={(e) => setTz(e.target.value)} style={{ width: 200 }} aria-label="时区" /></label>
        <div className="row">每日可用 <input type="number" min={10} max={180} value={minutes} onChange={(e) => setMinutes(Number(e.target.value))} style={{ width: 70 }} /> 分钟</div>
        <div className="row">休息日 {days.map((d, i) => (
          <label key={i} className="row" style={{ gap: 2 }}><input type="checkbox" checked={rest.includes(i)} onChange={(e) => setRest(e.target.checked ? [...rest, i] : rest.filter((x) => x !== i))} />周{d}</label>
        ))}</div>
      </div>
      <div className="card col section">
        <h2>3 · 既往官方成绩（可选）</h2>
        <label className="row"><input type="checkbox" checked={prior.on} onChange={(e) => setPrior({ ...prior, on: e.target.checked })} /> 我有 PTE 官方成绩</label>
        {prior.on && (
          <div className="row">
            {(['overall', 'speaking', 'writing', 'reading', 'listening'] as const).map((k) => (
              <label key={k} className="row" style={{ gap: 4 }}>{k} <input type="number" min={10} max={90} value={prior[k] || ''} onChange={(e) => setPrior({ ...prior, [k]: Number(e.target.value) })} style={{ width: 60 }} /></label>
            ))}
            <label className="row" style={{ gap: 4 }}>日期 <input type="date" value={prior.date} onChange={(e) => setPrior({ ...prior, date: e.target.value })} /></label>
          </div>
        )}
        <p className="small muted">官方成绩单独保存并标注来源，不会与本产品的练习指标混合。</p>
      </div>
      <div className="card col section">
        <h2>4 · 录音与隐私</h2>
        <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
          <span>我同意在口语题作答时录音。录音只保存在本机，用于回放与评分；可随时在「我的」中导出或删除。不会在题目以外的时间录音。</span>
        </label>
      </div>
      <button className="primary" disabled={!consent} onClick={submit}>保存并进入设备检测</button>
      <p className="small muted">之后可以做约 5 分钟的快速诊断，或跳过诊断先做通用教学（首页会标注“未检测”）。</p>
    </div>
  );
}
