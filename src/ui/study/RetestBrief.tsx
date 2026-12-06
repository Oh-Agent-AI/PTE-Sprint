import { useEffect, useState } from 'react';
import { useApp } from '../../app/store';
import { getPlan, startPlanTest } from '../../app/study';
import { exposureIndex, latestSprintOutcome } from '../../app/services';
import type { AssessmentPlan, SprintOutcome } from '../../sprint/assessment';
import { poolInventory } from '../../exams/pte-academic/bank';
import { DEVICE_CHECK_FRESH_MS } from '../../storage/db';

/** "去验证" page (M2 §05): skill, count, time and rules only — items unlock only inside the strict exam. */
export function RetestBrief({ planId, taskRef }: { planId: string; taskRef?: { sprintId: string; taskId: string } }) {
  const app = useApp();
  const [plan, setPlan] = useState<AssessmentPlan | null>(null);
  const [outcome, setOutcome] = useState<SprintOutcome | null>(null);
  const [available, setAvailable] = useState<number | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    void getPlan(planId).then((p) => setPlan(p ?? null));
    void latestSprintOutcome(planId).then(setOutcome);
  }, [planId]);
  useEffect(() => {
    if (!plan) return;
    void exposureIndex().then((ex) => setAvailable(poolInventory(ex).find((r) => r.type === 'RS' && r.band === plan.protocol.band)?.unseen ?? 0));
  }, [plan]);
  if (!plan) return <div className="main">加载中…</div>;
  const p = plan.protocol;
  const dc = app.profile?.deviceCheck;
  const deviceOk = !!dc && Date.now() - dc.passedAt <= DEVICE_CHECK_FRESH_MS;
  const needBaseline = (outcome?.baseline.valid ?? 0) < p.groupSize && plan.baselineRefs.length === 0;
  const role: 'baseline' | 'retest' | 'supplement' = needBaseline ? 'baseline' : outcome && outcome.retest.valid > 0 && outcome.retest.valid < p.groupSize ? 'supplement' : 'retest';
  const go = async () => {
    if (!deviceOk) { app.go({ name: 'device' }); return; }
    const r = await startPlanTest({ userId: app.profile!.userId, planId, role });
    if (!r.sessionId) { setMsg(`缺少可比新题：同难度带未见 RS 不足（缺 ${r.missing} 道）。请改约，或在补库后再测。已有记录不受影响。`); return; }
    app.go({ name: 'exam', sessionId: r.sessionId, taskRef });
  };
  return (
    <div className="main" style={{ maxWidth: 760 }}>
      <button className="ghost" onClick={() => app.go({ name: 'today' })}>← 返回概览</button>
      <h1>{role === 'baseline' ? 'RS 基线测评' : role === 'supplement' ? 'RS 补测' : 'RS 阶段复测'}</h1>
      <p className="muted">本页只说明验证内容和规则。题目在严格考试开始后才会出现。</p>
      <div className="card col section">
        <dl className="kv">
          <dt>验证技能</dt><dd>长句复述内容完整度（RS 有序内容匹配率）</dd>
          <dt>题量</dt><dd>{role === 'supplement' ? `补 ${p.groupSize - (outcome?.retest.valid ?? 0)} 道（上限 ${p.supplementLimit}，已在计划中冻结）` : `${p.groupSize} 道同难度带（${p.band}）首见题`}</dd>
          <dt>用时</dt><dd>约 {Math.ceil(p.groupSize * 0.5) + 2} 分钟</dd>
          <dt>规则</dt><dd>严格模式：音频只播一次，不能重播或重做，AI 教练与提示全部关闭，计时不暂停。</dd>
          <dt>通过条件（试验阈值）</dt><dd>{p.groupSize} 题中至少 {p.minItemsAtThreshold} 题 ≥ {Math.round(p.itemThreshold * 100)}%，且中位数较基线提升 ≥ {Math.round(p.minMedianDelta * 100)} 个百分点。</dd>
          <dt>可用新题</dt><dd>{available == null ? '…' : `${available} 道`}{available != null && available < p.groupSize && <span className="badge bad" style={{ marginLeft: 6 }}>不足</span>}</dd>
          <dt>设备</dt><dd>{deviceOk ? <span className="badge ok">检测有效</span> : <span className="badge bad">需要设备检测</span>}</dd>
        </dl>
        <p className="small muted">练习题、课程里出现过的句子以及近似题都不会出现在复测里。复测结果只用于本轮内部指标。</p>
      </div>
      {msg && <div className="notice bad section" role="alert">{msg}</div>}
      <div className="row">
        <button className="primary big" onClick={go}>{deviceOk ? '进入严格考试准备页' : '先做设备检测'}</button>
        <button onClick={() => app.go({ name: 'today' })}>改约（稍后再测）</button>
      </div>
    </div>
  );
}
