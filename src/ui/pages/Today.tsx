import { useEffect, useMemo, useState } from 'react';
import { createTest, PRESETS } from '../../app/actions';
import { pct, useApp } from '../../app/store';
import { dayIndex, daysUntil, postponeTask, todaysTasks, updateTask, type Sprint, type SprintTask } from '../../sprint/engine';
import { db } from '../../storage/db';
import { confirmSprint, discardCandidate, ensureStudyKit, proposeRsSprint, saveCandidate, startLesson, startPlanTest, type RsSprintCandidate } from '../../app/study';
import { latestSprintOutcome } from '../../app/services';
import { IMPROVEMENT_ZH, type SprintOutcome } from '../../sprint/assessment';
import { trialConfig } from '../../config/trial';


/**
 * Overview (目标驱动首页, M2 §03). In one screen: goal → what we observed (with evidence) → today's mission and why
 * → route → next verification. State-dependent primary action per §03 table.
 */
export function Today() {
  const app = useApp();
  const p = app.profile!;
  const today = new Date();
  const left = daysUntil(p.goal.examDate, today);
  const [candidate, setCandidate] = useState<RsSprintCandidate | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<SprintOutcome | null>(null);
  const sprint = app.sprint;
  const cfg = trialConfig().rs;

  useEffect(() => {
    let alive = true;
    if (sprint?.assessmentPlanId) void latestSprintOutcome(sprint.assessmentPlanId).then((o) => alive && setOutcome(o));
    else setOutcome(null);
    return () => { alive = false; };
  }, [sprint?.assessmentPlanId, app.allOutcomes.length, sprint?.status]);

  // Pending draft (survives reload; also shown after Coach proposes).
  const draft = useMemo(() => app.sprints.find((s) => s.status === 'draft' && s.candidateHash && (s.expiresAt ?? Infinity) > Date.now()), [app.sprints]);

  const rsContent = app.skillEvidence.filter((e) => e.metricId === 'rs.ordered_match' && e.applicability.diagnosis).sort((a, b) => a.observedAt - b.observedAt);
  const rsComparable = rsContent.filter((e) => e.applicability.baseline);
  const recent = rsContent.slice(-3);
  const endingMisses = recent.filter((e) => {
    const o = app.outcomes.find((x) => x.attempt_id === e.attemptId);
    const ops = o?.alignment?.filter((x) => x.op !== 'ins') ?? [];
    return ops.slice(Math.floor(ops.length * 2 / 3)).filter((x) => x.op === 'del' || x.op === 'sub').length >= 2;
  }).length;
  const weak = recent.some((e) => e.confidence === 'low');
  const scoring = app.sessions.some((s) => s.status !== 'in_progress' && s.startedAt != null && Object.values(s.answers).some((a) => !app.allOutcomes.some((o) => o.attempt_id === a.attempt_id)));

  const propose = async () => {
    setBusy(true);
    try {
      const c = await proposeRsSprint({ goal: p.goal, current: sprint, previousOutcome: outcome, now: Date.now() });
      await saveCandidate(c);
      setCandidate(c);
      await app.refresh();
    } finally { setBusy(false); }
  };
  const confirm = async (s: Sprint) => {
    setBusy(true);
    const r = await confirmSprint(s.id, s.candidateHash!, `ui_${s.id}_${s.candidateHash}`);
    setBusy(false);
    if (r.status !== 'ok') setMsg(({ EXPIRED: '候选已过期，请重新生成。', HASH_MISMATCH: '候选内容已变化，请重新查看后确认。', STALE_BASE: '当前计划已更新，这份候选基于旧版本，请重新生成差异。', NOT_DRAFT: '此候选已处理过。' } as Record<string, string>)[r.reasonCode ?? ''] ?? `未能确认：${r.reasonCode}`);
    setCandidate(null);
    await app.refresh();
  };
  const discard = async (s: Sprint) => { await discardCandidate(s.id); setCandidate(null); await app.refresh(); };

  const startTask = async (t: SprintTask) => {
    if (!sprint) return;
    if (t.kind === 'device_check') { app.go({ name: 'device' }); return; }
    if (t.kind === 'review') { app.go({ name: 'review' }); return; }
    if (t.kind === 'lesson') {
      const kit = await ensureStudyKit({ ownerId: p.userId, sprintId: sprint.id, planId: sprint.assessmentPlanId ?? null });
      const run = await startLesson({ ownerId: p.userId, definitionId: kit.generic ? 'lesson-rs-chunk-ending-generic' : (t.lessonId ?? 'lesson-rs-chunk-ending'), kitId: kit.id, sprintId: sprint.id, taskId: t.id });
      app.go({ name: 'lesson', runId: run.id });
      return;
    }
    if ((t.kind === 'stage_test' || t.kind === 'baseline') && sprint.assessmentPlanId) {
      if (t.kind === 'stage_test') { app.go({ name: 'retest_brief', planId: sprint.assessmentPlanId, taskRef: { sprintId: sprint.id, taskId: t.id } }); return; }
      if (!p.deviceCheck) { setMsg('严格测试需要先通过设备检测。'); app.go({ name: 'device' }); return; }
      const r = await startPlanTest({ userId: p.userId, planId: sprint.assessmentPlanId, role: 'baseline' });
      if (!r.sessionId) { setMsg(`缺少可比新题：测评题池中同难度带的未见 RS 不足（缺 ${r.missing} 道）。可改约或联系补库。`); return; }
      app.go({ name: 'exam', sessionId: r.sessionId, taskRef: { sprintId: sprint.id, taskId: t.id } });
      return;
    }
    const strictKinds = ['diagnostic', 'stage_test'];
    if (strictKinds.includes(t.kind) && !p.deviceCheck) { setMsg('请先完成设备检测，严格测试才能开始。'); return; }
    const opts = t.kind === 'diagnostic' ? PRESETS.diagnostic : t.kind === 'stage_test' ? PRESETS.stage_test
      : { kind: 'practice' as const, mode: 'practice' as const, counts: { [t.itemType!]: t.count ?? 3 }, title: t.title };
    const { sessionId, shortfall } = await createTest(p.userId, opts);
    if (!sessionId) { setMsg('题库中没有足够的题目。'); return; }
    if (Object.keys(shortfall).length) setMsg(`未见题不足：${JSON.stringify(shortfall)}，已按实际可用题数出卷。`);
    app.go({ name: 'exam', sessionId, taskRef: { sprintId: sprint.id, taskId: t.id } });
  };
  const mark = async (t: SprintTask, patch: Partial<SprintTask> | 'postpone') => {
    if (!sprint) return;
    await db.saveSprint(patch === 'postpone' ? postponeTask(sprint, t.id) : updateTask(sprint, t.id, patch));
    await app.refresh();
  };
  const quickDiagnostic = async () => {
    if (!p.deviceCheck) { app.go({ name: 'device' }); return; }
    const { sessionId } = await createTest(p.userId, PRESETS.quick_diagnostic);
    if (sessionId) app.go({ name: 'exam', sessionId });
  };
  const genericLesson = async () => {
    const kit = await ensureStudyKit({ ownerId: p.userId, sprintId: sprint?.id ?? null, planId: sprint?.assessmentPlanId ?? null });
    app.go({ name: 'kit', kitId: kit.id });
  };

  const tasks = sprint ? todaysTasks(sprint, today) : [];
  const mission = tasks.find((t) => t.status === 'todo');
  const missionMinutes = tasks.filter((t) => t.status === 'todo').reduce((a, t) => a + t.minutes, 0);
  const stage = sprint?.tasks.find((t) => t.kind === 'stage_test');
  const shown = candidate?.sprint ?? draft ?? null;

  // Primary action by state (§03 table).
  let primary: { label: string; run: () => void; note: string };
  if (!sprint && !shown) primary = rsContent.length ? { label: '生成 RS 冲刺计划', run: () => void propose(), note: '依据已有证据生成草稿，确认后生效。' } : { label: '做快速诊断（约 5 分钟）', run: () => void quickDiagnostic(), note: '证据不足：先做局部采样诊断。也可以直接开始通用教学。' };
  else if (shown) primary = { label: '查看并确认计划草稿', run: () => document.getElementById('draft')?.scrollIntoView(), note: '草稿只是预览，确认后才生成新版本。' };
  else if (sprint!.status === 'reviewing' || (outcome && outcome.improvementStatus !== 'insufficient_evidence' && stage?.status === 'done')) primary = { label: '查看阶段复盘', run: () => document.getElementById('stage')?.scrollIntoView(), note: '阶段结论已更新，下一轮草稿待确认。' };
  else if (sprint!.status === 'assessing' || scoring) primary = { label: '查看评分处理状态', run: () => app.go({ name: 'review' }), note: '评分处理中；已提交作答已保存。' };
  else if (sprint!.status === 'assessment_due' && stage?.status === 'todo') primary = { label: '开始阶段复测', run: () => void startTask(stage), note: '复测题目在严格考试中才会呈现。' };
  else if (mission) primary = { label: `继续今日冲刺 · ${mission.title}`, run: () => void startTask(mission), note: mission.purpose };
  else primary = { label: '查看下一步', run: () => document.getElementById('route')?.scrollIntoView(), note: '今日任务已完成。' };

  return (
    <div className="main">
      {/* 1. Goal */}
      <div className="row section">
        <div>
          <h1>概览</h1>
          <div className="muted" aria-label="考试目标">
            目标：总分 {p.goal.overall} · 口语 {p.goal.speaking} / 写作 {p.goal.writing} / 阅读 {p.goal.reading} / 听力 {p.goal.listening}
            {' · '}{left == null ? '考试日期待定' : left >= 0 ? `距离考试 ${left} 天` : '考试日期已过'} · 每日 {p.goal.dailyMinutes} 分钟
          </div>
          {p.priorScores.length > 0 && <div className="small muted">历史官方成绩（本人录入）：{p.priorScores.map((s) => `${s.date || '日期未填'} 总分 ${s.overall}`).join('；')}</div>}
        </div>
        <div className="spacer" />
        <button className="ghost" onClick={() => app.go({ name: 'profile' })}>编辑目标</button>
        {!p.deviceCheck && <button onClick={() => app.go({ name: 'device' })}>设备检测</button>}
      </div>
      {msg && <div className="notice section" role="status">{msg} <button className="ghost" onClick={() => setMsg(null)}>知道了</button></div>}

      {/* 2. Main card: today's mission, why, evidence */}
      <div className="card section col hero" aria-label="今日任务">
        <div className="row">
          <h2 style={{ margin: 0 }}>{sprint ? '今日任务' : '从这里开始'}</h2>
          {sprint && <span className="badge accent">Sprint v{sprint.version} · Day {Math.min(dayIndex(sprint, today) + 1, sprint.days)}/{sprint.days}</span>}
          {sprint?.goalText && <span className="small muted">阶段目标：{sprint.goalText}</span>}
          {sprint && missionMinutes > 0 && <span className="small muted">· 预计 {missionMinutes} 分钟</span>}
        </div>
        <div className="row">
          <button className="primary big" onClick={primary.run} disabled={busy}>{primary.label}</button>
          <span className="small muted">{primary.note}</span>
        </div>
        <div className="evidence-line">
          <strong className="small">我们观察到：</strong>{' '}
          {rsContent.length === 0 ? <span className="small">RS 观察不足（未检测）。<button className="ghost" onClick={quickDiagnostic}>做诊断</button><button className="ghost" onClick={genericLesson}>先做通用教学</button></span> : (
            <span className="small">
              RS 有序内容匹配率 {pct(avg(recent.map((e) => e.value)))}（最近 {recent.length} 题；可比严格样本 {rsComparable.length} 题）
              {endingMisses > 0 && <>，<a href="#" onClick={(e) => { e.preventDefault(); app.go({ name: 'review', sessionId: recent[recent.length - 1].sessionId, attemptId: recent[recent.length - 1].attemptId }); }}>最近 {recent.length} 题有 {endingMisses} 题遗漏句尾意群</a></>}
              {weak && <span className="badge warn" style={{ marginLeft: 6 }}>建议先确认：部分识别可靠性偏低</span>}
            </span>
          )}
        </div>
        {sprint && tasks.map((t) => (
          <div key={t.id} className={`task ${t.status === 'done' ? 'done' : ''}`}>
            <div className="col" style={{ gap: 2, flex: 1 }}>
              <div className="title"><strong>{t.title}</strong> <span className="small muted">· {t.minutes} 分钟</span>{t.day < dayIndex(sprint, today) && <span className="badge warn" style={{ marginLeft: 6 }}>逾期</span>}</div>
              <div className="small muted">为什么练：{t.purpose}</div>
              <div className="small muted">完成条件：{t.doneCondition}</div>
            </div>
            {t.status === 'todo' ? (
              <>
                <button className="primary" onClick={() => startTask(t)}>开始</button>
                <button className="ghost" onClick={() => mark(t, 'postpone')}>延期</button>
                <button className="ghost" onClick={() => mark(t, { status: 'skipped' })}>休息/跳过</button>
              </>
            ) : <span className="badge">{t.status === 'done' ? '已完成' : t.status === 'skipped' ? '已跳过' : t.status}</span>}
          </div>
        ))}
      </div>

      {/* Draft candidate */}
      {shown && (
        <div id="draft" className="card section col" aria-label="计划草稿">
          <div className="row"><h2 style={{ margin: 0 }}>计划草稿 v{shown.version}</h2><span className="badge warn">候选 · 待确认</span>
            <span className="small muted">有效期至 {shown.expiresAt ? new Date(shown.expiresAt).toLocaleString() : '—'}</span></div>
          {shown.goalText && <div><strong>阶段目标：</strong>{shown.goalText}</div>}
          <div className="small">{shown.rationale.map((r) => <div key={r}>• {r}</div>)}</div>
          {candidate && (candidate.diff.added.length > 0 || candidate.diff.removed.length > 0) && (
            <div className="small"><strong>与当前计划的差异（仅未来任务）：</strong>
              {candidate.diff.added.map((x) => <div key={`+${x}`} className="diff-add">+ {x}</div>)}
              {candidate.diff.removed.map((x) => <div key={`-${x}`} className="diff-del">− {x}</div>)}
            </div>
          )}
          <table>
            <thead><tr><th>天</th><th>任务</th><th>为什么</th><th>时长</th><th>完成条件</th></tr></thead>
            <tbody>{shown.tasks.map((t) => <tr key={t.id}><td>Day {t.day + 1}</td><td>{t.title}</td><td className="small muted">{t.purpose}</td><td>{t.minutes} 分</td><td className="small">{t.doneCondition}</td></tr>)}</tbody>
          </table>
          <div className="row">
            <button onClick={() => discard(shown)}>放弃</button>
            <button className="primary" disabled={busy} onClick={() => confirm(shown)}>确认并开始</button>
            {sprint && <span className="small muted">确认后只替换未来任务；当前一轮的记录保留可回看。</span>}
          </div>
        </div>
      )}

      <div className="grid2 section">
        {/* 3. Route */}
        <div id="route" className="card col" aria-label="路线">
          <h2>路线</h2>
          <ol className="route">
            <li className={rsComparable.length ? 'done' : 'now'}>基线 {rsComparable.length ? `· 已有 ${rsComparable.length} 条严格样本` : '· 待完成'}</li>
            <li className={sprint ? (stage?.status === 'done' ? 'done' : 'now') : ''}>当前 Sprint {sprint ? `v${sprint.version}（${sprint.startDate} 起 ${sprint.days} 天）` : '· 未开始'}</li>
            <li className={stage?.status === 'done' ? (outcome?.improvementStatus !== 'insufficient_evidence' ? 'done' : 'now') : ''}>阶段复测 {stage ? `· Day ${stage.day + 1}` : ''}</li>
            <li className={draft ? 'now' : ''}>下一轮 · {draft ? '草稿待确认' : '待规划'}</li>
            <li>考前模拟 · 三题型严格模拟（非完整 PTE 模考）</li>
            <li>考试日 {p.goal.examDate ?? '（待定）'}</li>
          </ol>
          {sprint && <div className="small muted">已完成活动 {sprint.tasks.filter((t) => t.status === 'done').length}/{sprint.tasks.length}（与阶段验收结论分开计算）</div>}
        </div>

        {/* 4. Next verification + stage */}
        <div id="stage" className="card col" aria-label="下一次验证">
          <h2>下一次验证</h2>
          {stage ? (
            <>
              <div>{stage.title} · {stageDate(sprint!, stage.day)}</div>
              <div className="small muted">验证内容：同难度未见 RS {cfg.groupSize} 题，至少 {cfg.minItemsAtThreshold} 题有序匹配 ≥ {Math.round(cfg.itemThreshold * 100)}%，中位数较基线提升 ≥ {Math.round(cfg.minMedianDelta * 100)} 个百分点（试验阈值）。</div>
              <div className="small muted">设备要求：耳机 + 麦克风，设备检测 7 天内有效。备选：可延期到次日。</div>
            </>
          ) : <p className="muted small">还没有阶段复测。</p>}
          {outcome && (
            <div className="col stage-result" aria-live="polite">
              <div className="row"><strong>阶段结论：</strong><span className={`badge ${outcome.improvementStatus === 'met_and_improved' ? 'ok' : outcome.improvementStatus === 'insufficient_evidence' ? '' : 'warn'}`}>{IMPROVEMENT_ZH[outcome.improvementStatus]}</span><span className="small muted">结论修订 r{outcome.revision}{outcome.changedConclusion ? ' · 因重评分已变更' : ''}</span></div>
              <div className="small">基线中位数 {pct(outcome.baseline.median)}（{outcome.baseline.valid}/{outcome.baseline.required}）→ 复测中位数 {pct(outcome.retest.median)}（{outcome.retest.valid}/{outcome.retest.required}）{outcome.delta != null && ` · 变化 ${outcome.delta >= 0 ? '+' : ''}${Math.round(outcome.delta * 100)} 个百分点`}</div>
              {outcome.reasonCodes.length > 0 && <div className="small muted">说明：{outcome.reasonCodes.map(reasonZh).join('；')}</div>}
              <div className="small muted">仅适用于本轮内部指标，不推断 Pearson 分数或因果疗效。</div>
              {(sprint?.status === 'reviewing' || outcome.improvementStatus !== 'insufficient_evidence') && !shown && <div><button className="primary" disabled={busy} onClick={propose}>生成下一轮计划草稿</button></div>}
            </div>
          )}
          {!sprint && !shown && rsContent.length > 0 && <div><button className="primary" disabled={busy} onClick={propose}>生成 RS 冲刺计划</button></div>}
        </div>
      </div>
    </div>
  );
}

function stageDate(s: Sprint, day: number) {
  const d = new Date(new Date(s.startDate + 'T00:00:00').getTime() + day * 86_400_000);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
function avg(xs: number[]) { return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; }
function reasonZh(code: string) {
  const [k, n] = code.split(':');
  return ({ BASELINE_MISSING: `基线缺 ${n} 个有效样本`, RETEST_MISSING: `复测缺 ${n} 个有效样本`, BASELINE_ALREADY_MET: '基线已达到本轮阈值（建议下一轮设保持性目标或提高难度）' } as Record<string, string>)[k] ?? code;
}

