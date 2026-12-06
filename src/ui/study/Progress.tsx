import { useEffect, useState } from 'react';
import { pct, useApp } from '../../app/store';
import { db } from '../../storage/db';
import { IMPROVEMENT_ZH, type AssessmentPlan, type SprintOutcome } from '../../sprint/assessment';
import { REASON_ZH, type ReasonCode } from '../../evidence/policy';

/** Progress (M2 §04): skill trend with sample size, confidence and applicability; retest & sprint history by version. */
export function Progress() {
  const app = useApp();
  const [plans, setPlans] = useState<AssessmentPlan[]>([]);
  const [outs, setOuts] = useState<SprintOutcome[]>([]);
  useEffect(() => {
    void db.listRows<AssessmentPlan>('plans').then(setPlans);
    void db.listRows<SprintOutcome>('sprintOutcomes').then(setOuts);
  }, [app.allOutcomes.length]);
  const reasonCounts = new Map<ReasonCode, number>();
  for (const c of app.classifications) for (const r of c.reasons.retest) reasonCounts.set(r, (reasonCounts.get(r) ?? 0) + 1);
  return (
    <div className="main">
      <h1>进度</h1>
      <p className="muted section">所有数值都是本产品的内部练习指标，单位如表所示，不是 PTE 官方 10–90 分，也不是预测分。样本不足时显示“未知”。</p>
      <div className="card section">
        <h2>能力档案</h2>
        <table>
          <thead><tr><th>技能</th><th>指标</th><th>学习估计</th><th>严格可比</th><th>样本（全部 / 可比）</th><th>置信度</th><th>趋势</th></tr></thead>
          <tbody>{app.skills.map((s) => (
            <tr key={s.skill}>
              <td>{s.label}</td><td className="small">{s.metricIds.join(', ') || '—'}</td>
              <td>{s.estimate == null ? <span className="badge">未知</span> : pct(s.estimate)}</td>
              <td>{s.comparableEstimate == null ? '—' : pct(s.comparableEstimate)}</td>
              <td>{s.evidenceCount} / {s.comparableCount}{s.assistedShare > 0 && <div className="small muted">含辅助/练习 {Math.round(s.assistedShare * 100)}%</div>}</td>
              <td>{s.confidence === 'unknown' ? '未知' : s.confidence}</td>
              <td>{s.trend == null ? '—' : `${s.trend >= 0 ? '+' : ''}${Math.round(s.trend * 100)}`}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <div className="card section">
        <h2>阶段复测历史</h2>
        {plans.length === 0 ? <p className="muted">还没有测评计划。</p> : (
          <table>
            <thead><tr><th>计划</th><th>状态</th><th>基线</th><th>复测</th><th>结论</th><th>修订</th><th>口径</th></tr></thead>
            <tbody>{plans.sort((a, b) => b.createdAt - a.createdAt).map((p) => {
              const o = outs.filter((x) => x.planId === p.id).sort((a, b) => b.revision - a.revision)[0];
              return (
                <tr key={p.id}>
                  <td className="small">{new Date(p.createdAt).toLocaleDateString()} · {p.protocol.band}</td><td>{p.status}</td>
                  <td>{o ? `${pct(o.baseline.median)}（${o.baseline.valid}/${o.baseline.required}）` : '—'}</td>
                  <td>{o ? `${pct(o.retest.median)}（${o.retest.valid}/${o.retest.required}）` : '—'}</td>
                  <td>{o ? IMPROVEMENT_ZH[o.improvementStatus] : '—'}{o?.changedConclusion && <span className="badge warn" style={{ marginLeft: 4 }}>已修订</span>}</td>
                  <td>r{o?.revision ?? 0}</td>
                  <td className="small muted">{p.metricVersion} · {p.eligibilityPolicyVersion} · {p.trialVersion}</td>
                </tr>
              );
            })}</tbody>
          </table>
        )}
      </div>
      <div className="card">
        <h2>未计入验收的作答（原因）</h2>
        {reasonCounts.size === 0 ? <p className="muted small">暂无。</p> : <div className="row">{[...reasonCounts.entries()].map(([r, n]) => <span key={r} className="badge" title={r}>{REASON_ZH[r]} × {n}</span>)}</div>}
      </div>
    </div>
  );
}
