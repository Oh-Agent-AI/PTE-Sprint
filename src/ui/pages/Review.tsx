import { RecordingPlayer } from '../components/RecordingPlayer';
import { useEffect, useState } from 'react';
import { createTest } from '../../app/actions';
import { rescoreWithAsr, rescoreWithSelfCheck, retryScoring } from '../../app/services';
import { REASON_ZH } from '../../evidence/policy';
import { ensureStudyKit, startLesson } from '../../app/study';
import { isDesktop } from '../../audio/nativeAsr';
import { fmtDate, pct, useApp } from '../../app/store';
import type { ExamEvent, ExamSession } from '../../exam-core/types';
import { getQuestion } from '../../exams/pte-academic/bank';
import { ITEM_SPECS, SKILL_LABELS } from '../../exams/pte-academic/spec';
import { STATUS_LABEL, type ReviewItem } from '../../review/items';
import { db } from '../../storage/db';
import { OutcomeCard } from '../components/OutcomeCard';
import { tokenize } from '../../assessment/text';

export function Review() {
  const app = useApp();
  const route = app.route.name === 'review' ? app.route : { name: 'review' as const };
  const session = route.sessionId ? app.sessions.find((s) => s.id === route.sessionId) : undefined;
  return session ? <SessionReport session={session} /> : <ReviewCenter />;
}

function ReviewCenter() {
  const app = useApp();
  const [filter, setFilter] = useState<'open' | 'all'>('open');
  const [msg, setMsg] = useState<string | null>(null);
  const items = app.reviews.filter((r) => filter === 'all' || !['improved'].includes(r.status));

  const practiceOriginal = async (r: ReviewItem) => {
    const { sessionId } = await createTest(app.profile!.userId, { kind: 'practice', mode: 'practice', questionIds: [{ id: r.questionId, type: r.type }], title: `复习 · ${r.questionId}（原题，巩固记忆）` });
    if (sessionId) app.go({ name: 'exam', sessionId });
  };
  const retest = async (r: ReviewItem) => {
    if (!app.profile!.deviceCheck) { setMsg('严格复测需要先完成设备检测。'); return; }
    // H1: the retest session explicitly targets this review item; only it receives the results.
    const { sessionId } = await createTest(app.profile!.userId, { kind: 'retest', mode: 'strict', counts: { [r.type]: 2 }, requireUnseen: true, requireFull: true, title: `独立复测 · ${ITEM_SPECS[r.type].name}（未见题）`, assessment: { role: 'retest', targetReviewId: r.id, targetSkill: r.skill } });
    if (!sessionId) { setMsg(`缺少可比新题：${ITEM_SPECS[r.type].name} 的未见测评题不足 2 道，无法进行独立复测。原题重练只算记忆巩固。`); return; }
    app.go({ name: 'exam', sessionId });
  };
  const kitFrom = async (r: ReviewItem) => {
    const kit = await ensureStudyKit({ ownerId: app.profile!.userId, sprintId: app.sprint?.id ?? null, planId: app.sprint?.assessmentPlanId ?? null });
    if (r.type === 'RS') {
      const run = await startLesson({ ownerId: app.profile!.userId, definitionId: kit.generic ? 'lesson-rs-chunk-ending-generic' : 'lesson-rs-chunk-ending', kitId: kit.id, sprintId: app.sprint?.id ?? null, evidenceAttemptId: r.sourceAttemptId });
      app.go({ name: 'lesson', runId: run.id, evidenceAttemptId: r.sourceAttemptId });
    } else app.go({ name: 'kit', kitId: kit.id });
  };
  const correct = async (r: ReviewItem, rejected: boolean, note?: string) => {
    await db.saveReview({ ...r, diagnosisRejected: rejected, learnerNote: note ?? r.learnerNote });
    await app.refresh();
  };
  const star = async (r: ReviewItem) => { await db.saveReview({ ...r, starred: !r.starred }); await app.refresh(); };

  const finished = app.sessions.filter((s) => s.startedAt != null && s.status !== 'in_progress');

  return (
    <div className="main">
      <h1>Review</h1>
      <p className="muted section">错题按技能聚类。原题重练用于记忆巩固；只有<strong>未见过的同题型新题</strong>表现良好，才会判定为“已改善”（至少 2 次）。</p>
      {msg && <div className="notice section">{msg} <button className="ghost" onClick={() => setMsg(null)}>知道了</button></div>}
      <div className="card section">
        <div className="row"><h2 style={{ margin: 0 }}>错题与弱点</h2><div className="spacer" />
          <select value={filter} onChange={(e) => setFilter(e.target.value as 'open' | 'all')}><option value="open">未改善</option><option value="all">全部</option></select>
        </div>
        {items.length === 0 ? <p className="muted" style={{ marginTop: 10 }}>暂无错题。完成一次测试后，低于 80% 练习分的题目会出现在这里。</p> : (
          <table style={{ marginTop: 10 }}>
            <thead><tr><th></th><th>题目</th><th>技能</th><th>错误模式</th><th>状态</th><th>独立复测</th><th>下次复习</th><th></th></tr></thead>
            <tbody>
              {items.map((r) => {
                const q = getQuestion(r.questionId);
                return (
                  <tr key={r.id}>
                    <td><button className="ghost" title="收藏" onClick={() => star(r)}>{r.starred ? '★' : '☆'}</button></td>
                    <td><span className="badge">{r.type}</span> <span className="small">{q.text.slice(0, 48)}{q.text.length > 48 ? '…' : ''}</span></td>
                    <td className="small">{SKILL_LABELS[r.skill]}</td>
                    <td className="small">
                      {r.diagnosisRejected ? <span className="muted">（你已标记诊断不准确）</span> : r.errorCodes.join(', ')}
                      <div><button className="ghost small" onClick={() => correct(r, !r.diagnosisRejected)}>{r.diagnosisRejected ? '恢复诊断' : '诊断不准确'}</button></div>
                    </td>
                    <td><span className={`badge ${r.status === 'improved' ? 'ok' : r.status === 'due' || r.status === 'unresolved' ? 'warn' : ''}`}>{STATUS_LABEL[r.status]}</span></td>
                    <td className="small">{r.independentRetests.length ? r.independentRetests.map((x) => pct(x.score)).join(' / ') : '—'}{r.repeats.length ? <div className="muted">原题重练 {r.repeats.length} 次（巩固）</div> : null}
                      {(r.rejectedRetests?.length ?? 0) > 0 && <div className="muted" title={r.rejectedRetests!.map((x) => x.reasons.join(',')).join(' | ')}>未计入 {r.rejectedRetests!.length} 次：{[...new Set(r.rejectedRetests!.flatMap((x) => x.reasons))].map((c) => REASON_ZH[c]).join('、')}</div>}</td>
                    <td className="small">{fmtDate(r.dueAt)}</td>
                    <td><div className="col" style={{ gap: 4 }}>
                      <button onClick={() => practiceOriginal(r)}>重练原题</button>
                      <button className="primary" onClick={() => retest(r)}>未见题复测</button>
                      {r.type === 'RS' && <button className="ghost" onClick={() => kitFrom(r)}>从这条证据开始学习</button>}
                    </div></td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
      <div className="card">
        <h2>考试报告</h2>
        {finished.length === 0 ? <p className="muted">暂无。</p> : (
          <table><tbody>
            {finished.map((s) => (
              <tr key={s.id} className="clickable" onClick={() => app.go({ name: 'review', sessionId: s.id })}>
                <td>{fmtDate(s.startedAt)}</td><td>{s.blueprint.title}</td><td>{s.mode === 'strict' ? '严格' : '练习'}</td><td>{s.comparable ? '' : <span className="badge warn">不可比</span>}</td>
              </tr>
            ))}
          </tbody></table>
        )}
      </div>
    </div>
  );
}

function SessionReport({ session }: { session: ExamSession }) {
  const app = useApp();
  const answers = Object.values(session.answers).sort((a, b) => a.itemIndex - b.itemIndex);
  const [sel, setSel] = useState(route0(app, answers[0]?.attempt_id));
  const [events, setEvents] = useState<ExamEvent[]>([]);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [selfCheck, setSelfCheck] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);

  useEffect(() => { void db.listEvents(session.id).then(setEvents); }, [session.id]);
  const ans = answers.find((a) => a.attempt_id === sel) ?? answers[0];
  const outcome = ans ? app.outcomes.find((o) => o.attempt_id === ans.attempt_id) : undefined;
  const revisions = ans ? app.allOutcomes.filter((o) => o.attempt_id === ans.attempt_id).length : 0;
  const q = ans ? getQuestion(ans.questionId) : null;

  useEffect(() => {
    let url: string | null = null;
    setAudioUrl(null); setSelfCheck(new Set());
    if (ans?.answer.kind === 'audio' && ans.answer.recordingId) {
      void db.getRecording(ans.answer.recordingId).then((r) => { if (r) { url = URL.createObjectURL(r.blob); setAudioUrl(url); } });
    }
    return () => { if (url) URL.revokeObjectURL(url); };
  }, [ans?.attempt_id]); // eslint-disable-line react-hooks/exhaustive-deps

  const scored = answers.map((a) => app.outcomes.find((o) => o.attempt_id === a.attempt_id));
  const valid = scored.filter((o) => o?.practice_score != null);
  const pending = scored.filter((o) => !o).length;
  const failed = scored.filter((o) => o?.verification_status === 'failed').length;
  const partial = scored.filter((o) => o?.verification_status === 'partial').length;
  const byType = (['RA', 'RS', 'WFD'] as const).map((t) => {
    const os = answers.map((a, i) => [a, scored[i]] as const).filter(([a, o]) => a.type === t && o?.practice_score != null);
    return { t, n: answers.filter((a) => a.type === t).length, avg: os.length ? os.reduce((x, [, o]) => x + o!.practice_score!, 0) / os.length : null };
  }).filter((x) => x.n);
  const dur = session.completedAt && session.startedAt ? Math.round((session.completedAt - session.startedAt) / 1000) : null;

  const submitSelfCheck = async () => {
    if (!q || !ans) return;
    setBusy(true);
    const words = tokenize(q.text);
    const said = words.filter((_, i) => selfCheck.has(i)).join(' ');
    await rescoreWithSelfCheck(session, ans.attempt_id, said);
    await app.refresh();
    setBusy(false);
  };

  return (
    <div className="main">
      <div className="row section">
        <button onClick={() => app.go({ name: 'review' })}>← 复习中心</button>
        <div><h1>{session.blueprint.title}</h1><div className="muted small">{fmtDate(session.startedAt)} · {session.mode === 'strict' ? '严格模式' : '练习模式'} · 规则 {session.specVersion}</div></div>
      </div>
      <div className="grid3 section">
        <div className="card"><div className="muted small">完成度</div><h2>{answers.length}/{session.blueprint.items.length}</h2><div className="small muted">用时 {dur == null ? '—' : `${Math.floor(dur / 60)} 分 ${dur % 60} 秒`}</div></div>
        <div className="card"><div className="muted small">有效性</div><h2>{session.comparable ? '可比' : '不可比'}</h2><div className="small muted">{session.anomalies.length ? `异常：${session.anomalies.join('，')}` : '无异常记录'}</div></div>
        <div className="card"><div className="muted small">评估状态</div><h2>{valid.length} 已评估</h2><div className="small muted">{partial} 部分 · {failed} 无法评估 · {pending} 处理中</div></div>
        {byType.map((x) => (
          <div key={x.t} className="card"><div className="muted small">{ITEM_SPECS[x.t].name} 平均练习分</div><h2>{pct(x.avg)}</h2><div className="small muted">{x.n} 题 · 内部尺度，非 PTE 官方分</div></div>
        ))}
      </div>
      {answers.length === 0 ? <p className="muted">本次没有提交任何作答。</p> : (
        <div className="review3">
          <div className="card qlist" style={{ padding: 6 }}>
            {answers.map((a, i) => (
              <button key={a.attempt_id} className={a.attempt_id === ans?.attempt_id ? 'active' : ''} onClick={() => setSel(a.attempt_id)}>
                <span className="badge">{a.type}</span><span>第 {a.itemIndex + 1} 题</span><span className="spacer" />
                <span className="small">{scored[i]?.practice_score != null ? pct(scored[i]!.practice_score) : scored[i] ? '—' : '…'}</span>
              </button>
            ))}
          </div>
          <div className="card col">
            {q && ans && (
              <>
                <h3>原题 <span className="badge">{q.id} v{q.version}</span></h3>
                <div className="passage" style={{ fontSize: 15 }}>{q.text}</div>
                <h3 style={{ marginTop: 8 }}>你的作答</h3>
                {ans.answer.kind === 'text' ? (
                  <div className="passage" style={{ fontSize: 15 }}>{ans.answer.text || <span className="muted">（空）</span>} <span className="small muted">· {ans.answer.endedBy === 'timeout' ? '超时自动提交' : '手动提交'}</span></div>
                ) : (
                  <div className="col">
                    {audioUrl ? <RecordingPlayer src={audioUrl} /> : <span className="muted">无录音</span>}
                    <span className="small muted">录音结束方式：{({ silence: '静音自动结束', max_time: '达到最长时间', user: '手动结束', no_audio: '无音频', device_error: '设备异常/中断' })[ans.answer.endedBy]} · {(ans.answer.durationMs / 1000).toFixed(1)}s</span>
                    {ans.answer.liveTranscript && <span className="small">语音识别：{ans.answer.liveTranscript}</span>}
                  </div>
                )}
                {ans.assistance.length > 0 && <div className="small muted">使用的练习辅助：{ans.assistance.join(', ')}</div>}
                {ans.answer.kind === 'audio' && ans.answer.recordingId && isDesktop() && outcome && (
                  <div className="row">
                    <button disabled={busy} onClick={async () => { setBusy(true); await rescoreWithAsr(session, ans.attempt_id); await app.refresh(); setBusy(false); }}>
                      {busy ? '识别中…' : '用系统语音识别重新评分'}
                    </button>
                    <span className="small muted">生成新的评分版本，旧版本保留</span>
                  </div>
                )}
                {ans.answer.kind === 'audio' && ans.answer.recordingId && outcome && outcome.verification_status !== 'failed' && (
                  <div className="card flat col" style={{ marginTop: 8 }}>
                    <h3>内容自查</h3>
                    <p className="small muted">回放录音，点选你<strong>清楚说出</strong>的词。系统会据此生成一个新的评分版本（低置信度，标注为自查）。</p>
                    <div style={{ lineHeight: 2.2 }}>
                      {tokenize(q.text).map((w, i) => (
                        <button key={i} className={selfCheck.has(i) ? 'primary' : ''} style={{ padding: '2px 8px', marginRight: 4, marginBottom: 4 }}
                          onClick={() => { const n = new Set(selfCheck); if (n.has(i)) n.delete(i); else n.add(i); setSelfCheck(n); }}>{w}</button>
                      ))}
                    </div>
                    <div className="row">
                      <button className="ghost" onClick={() => setSelfCheck(new Set(tokenize(q.text).map((_, i) => i)))}>全选</button>
                      <button className="ghost" onClick={() => setSelfCheck(new Set())}>清空</button>
                      <button className="primary" disabled={busy} onClick={submitSelfCheck}>提交自查</button>
                    </div>
                  </div>
                )}
                <h3 style={{ marginTop: 8 }}>事件时间轴</h3>
                <div className="timeline">
                  {events.filter((e) => e.attempt_id === ans.attempt_id).map((e) => (
                    <div key={e.event_id}>+{(e.monotonic_ms / 1000).toFixed(1)}s #{e.sequence} {e.type} {Object.keys(e.payload).length ? JSON.stringify(e.payload) : ''}</div>
                  ))}
                </div>
              </>
            )}
          </div>
          <div className="card col">
            <h3>诊断 {revisions > 1 && <span className="badge">共 {revisions} 个评分版本</span>}</h3>
            {outcome ? <OutcomeCard o={outcome} /> : <p className="muted">评分处理中…（作答已保存）</p>}
            {outcome && (outcome.verification_status === 'failed' || outcome.verification_status === 'partial') && (
              <div className="row"><button disabled={busy} onClick={async () => { setBusy(true); await retryScoring(session, ans!.attempt_id); await app.refresh(); setBusy(false); }}>重试评分</button><span className="small muted">生成新的评分修订，旧版本保留</span></div>
            )}
            {ans && (() => {
              const c = app.classifications.find((x) => x.attemptId === ans.attempt_id);
              if (!c) return null;
              const main = c.evidence.find((e) => e.skillId === 'speaking.content' || e.skillId === 'listening.recall');
              const reasons = main ? main.reasons.retest : c.reasons.retest;
              return (
                <div className="card flat col small">
                  <strong>证据资格（Evidence Policy）</strong>
                  <div>学习诊断：{(main ? main.applicability.diagnosis : c.reasons.diagnosis.length === 0) ? '可用' : '不可用'}{main?.labels.length ? `（${main.labels.join('，')}）` : ''}</div>
                  <div>基线 / 独立复测：{reasons.length === 0 ? <span className="badge ok">可用</span> : <span>不计入 — {reasons.map((r) => REASON_ZH[r]).join('、')}</span>}</div>
                  {c.evidence.length > 0 && <div className="muted">指标：{c.evidence.map((e) => `${e.metricId} ${Math.round(e.value * 100)}%`).join(' · ')}</div>}
                </div>
              );
            })()}
            {outcome && outcome.errors.some((e) => e.code !== 'transcript_unavailable') && (
              <div className="col">
                <h3>建议训练</h3>
                <TrainingHints codes={outcome.errors.map((e) => e.code)} />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

function route0(app: ReturnType<typeof useApp>, fallback?: string) {
  return app.route.name === 'review' && app.route.attemptId ? app.route.attemptId : fallback;
}

const HINTS: Partial<Record<string, string>> = {
  missed_function_word: '慢速辨听：重点听冠词、助动词、介词；先跟读短语块（如 “has been moved to”），再整句复述。',
  missed_content_word: '意群记忆：把句子切成 3 段，每段抓住一个实词；复述时先说主干。',
  misspelling: '拼写巩固：把拼错的词加入词表，抄写 3 遍并在新句子中听写。',
  word_substitution: '精确复述：避免同义替换，原样复述词形与词序。',
  extra_words: '不要补充或改写句子；只写/说听到的内容。',
  late_start: '起始训练：音频结束后 1 秒内开口；可先说第一个意群，保持连续。',
  long_pauses: '流利度：按意群停顿，避免回读；读错就继续向前。',
  incomplete_response: '记忆长度：先练 6–8 词短句，再逐步加长。',
  no_response: '检查麦克风与作答时机；在练习模式中使用“慢速播放”熟悉节奏。',
};
function TrainingHints({ codes }: { codes: string[] }) {
  const uniq = [...new Set(codes)].filter((c) => HINTS[c]);
  return <div className="col small">{uniq.map((c) => <div key={c}>• {HINTS[c]}</div>)}</div>;
}
