import { useEffect, useRef, useState } from 'react';
import { useApp } from '../../app/store';
import { continueLesson, getRun, pauseLesson, recoverLesson, resumeLesson, submitLessonStep } from '../../app/study';
import { lessonDefinition } from '../../learning/studyKit';
import { stepOf, type LessonRun, type StepDef } from '../../learning/lesson';
import { getQuestion } from '../../exams/pte-academic/bank';
import { speak } from '../../audio/tts';
import { releaseMic, startRecording, type ActiveRecording } from '../../audio/recorder';
import { startTranscriber } from '../../audio/asr';
import { newId } from '../../exam-core/ids';
import { recordLearningExposure } from '../../app/services';
import { AlignmentView } from '../components/Words';
import { matchContent } from '../../assessment/content';
import { CARD_ZH } from '../../coach/tools';

/**
 * Lesson Runtime UI (M2 §04/§07): left steps · middle coach flow · right activity + evidence drawer.
 * Every step is persisted (submission → evaluation) before it is shown as done; reloading resumes the last step.
 */
export function LessonPlayer({ runId }: { runId: string }) {
  const app = useApp();
  const [run, setRun] = useState<LessonRun | null>(null);
  const [saving, setSaving] = useState<'idle' | 'saving' | 'saved' | 'failed'>('idle');
  const [err, setErr] = useState<string | null>(null);
  const [drawer, setDrawer] = useState(false);
  const drawerBtn = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    void (async () => {
      let r = await getRun(runId);
      if (r?.status === 'evaluating') r = await recoverLesson(r); // crash between submit and evaluation
      if (r?.status === 'paused') r = await resumeLesson(r);
      setRun(r ?? null);
    })();
    return () => releaseMic();
  }, [runId]);

  if (!run) return <div className="main">加载课程…</div>;
  const def = lessonDefinition(run.definitionId)!;
  const step = stepOf(def, run.activeStepId);
  const last = run.submissions.at(-1);
  const fb = run.status === 'feedback' && last?.stepId === step.id ? last.evaluation : undefined;
  const totalMin = def.steps.filter((s) => run.path.includes(s.id)).reduce((a, s) => a + s.minutes, 0);

  const submit = async (response: Record<string, unknown>, assistance: string[] = []) => {
    setSaving('saving'); setErr(null);
    try { setRun(await submitLessonStep(run, response, assistance, newId('req'))); setSaving('saved'); }
    catch (e) { setSaving('failed'); setErr(`保存失败，本步未提交：${String(e)}。可重试。`); }
  };
  const next = async () => {
    setSaving('saving');
    try { const r = await continueLesson(run); setRun(r); setSaving('idle'); if (r.status === 'completed') await app.refresh(); }
    catch (e) { setSaving('failed'); setErr(String(e)); }
  };
  const pause = async () => { setRun(await pauseLesson(run)); app.go({ name: 'today' }); };

  return (
    <div className="lesson3">
      <nav className="lesson-steps card" aria-label="课程步骤">
        <h3>{def.title}</h3>
        <div className="small muted">{def.objective}</div>
        <ol>
          {def.steps.filter((s) => s.id !== 'supplement' && s.id !== 'recapture' && s.id !== 'weakform' && s.id !== 'remodel' || run.path.includes(s.id)).map((s) => (
            <li key={s.id} className={run.completedStepIds.includes(s.id) ? 'done' : s.id === run.activeStepId ? 'now' : ''} aria-current={s.id === run.activeStepId ? 'step' : undefined}>
              {s.title} <span className="small muted">{s.minutes ? `${s.minutes}′` : ''}</span>
            </li>
          ))}
        </ol>
        <div className="small muted">约 {totalMin} 分钟 · 课程版本 v{def.version} · 运行 r{run.revision}</div>
        <div className="row"><button onClick={pause}>暂停并退出</button></div>
      </nav>

      <section className="lesson-flow card col" aria-live="polite">
        <div className="coach-msg"><strong>教练：</strong>{step.why}</div>
        {run.path.length > 1 && (() => {
          const prev = run.submissions.filter((s) => s.evaluation && !s.evaluation.retry).at(-1);
          return prev?.evaluation?.reason ? <div className="coach-msg small">为什么到这一步：{prev.evaluation.reason}</div> : null;
        })()}
        <div className="small muted">完成条件：{step.doneWhen}</div>
        <div className="tool-card row">
          <span className={`badge ${saving === 'saved' ? 'ok' : saving === 'failed' ? 'bad' : ''}`}>{saving === 'saving' ? CARD_ZH.preparing : saving === 'saved' ? CARD_ZH.saved : saving === 'failed' ? CARD_ZH.failed : CARD_ZH.available}</span>
          <span className="small muted">{run.status === 'completed' ? '课程已完成并保存。' : saving === 'saved' ? '本步作答已持久化（可中断后恢复）。' : '提交后才会保存。'}</span>
        </div>
        {err && <div className="notice bad" role="alert">{err}</div>}
        {fb && (
          <div className={`notice ${fb.retry ? 'bad' : 'info'}`} role="status">
            {fb.feedback}
            <div className="row" style={{ marginTop: 8 }}><button className="primary" onClick={next}>{fb.retry ? '重试本步' : '继续'}</button></div>
          </div>
        )}
        {run.status === 'completed' && (
          <div className="col">
            <div className="notice info">课程完成。课程中的表现是训练证据，不计入能力验收。是否改善，要看未见 RS 新题的严格复测。</div>
            <div className="row">
              {app.sprint?.assessmentPlanId && <button className="primary" onClick={() => app.go({ name: 'retest_brief', planId: app.sprint!.assessmentPlanId! })}>查看复测说明</button>}
              <button onClick={() => app.go({ name: 'kit', kitId: run.kitId ?? undefined })}>打开学习包与闪卡</button>
              <button onClick={() => app.go({ name: 'today' })}>回到概览</button>
            </div>
          </div>
        )}
      </section>

      <section className="lesson-activity card col" aria-label="活动">
        <div className="row"><h3 style={{ margin: 0 }}>{step.title}</h3><div className="spacer" />
          <button ref={drawerBtn} className="ghost" aria-expanded={drawer} onClick={() => setDrawer(!drawer)}>证据</button></div>
        {run.status === 'awaiting_response' && <Activity key={`${step.id}:${run.revision}`} step={step} runId={run.id} evidenceAttemptId={run.evidenceAttemptId} onSubmit={submit} disabled={saving === 'saving'} />}
        {drawer && <EvidenceDrawer attemptId={run.evidenceAttemptId} onClose={() => { setDrawer(false); drawerBtn.current?.focus(); }} />}
      </section>
    </div>
  );
}

function EvidenceDrawer({ attemptId, onClose }: { attemptId: string | null; onClose: () => void }) {
  const app = useApp();
  const rs = app.skillEvidence.filter((e) => e.metricId === 'rs.ordered_match' && e.applicability.diagnosis).slice(-3);
  const focus = attemptId ? rs.filter((e) => e.attemptId === attemptId) : rs;
  return (
    <div className="drawer col" role="dialog" aria-label="证据" onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}>
      <div className="row"><strong>作答证据</strong><div className="spacer" /><button className="ghost" onClick={onClose} autoFocus>关闭</button></div>
      {focus.length === 0 ? <p className="small muted">还没有 RS 作答证据（通用练习）。</p> : focus.map((e) => {
        const o = app.outcomes.find((x) => x.attempt_id === e.attemptId);
        return (
          <div key={e.id} className="col small">
            <div>有序内容匹配 {Math.round(e.value * 100)}% · 识别可信度 {e.confidence}{e.reasons.retest.length ? ` · 不计入验收：${e.reasons.retest.join(', ')}` : ''}</div>
            {o?.alignment && <AlignmentView ops={o.alignment} />}
            <div className="muted">这是对转录的观察，可能有识别误差。可在复盘页回放录音。</div>
            <button className="ghost" onClick={() => app.go({ name: 'review', sessionId: e.sessionId, attemptId: e.attemptId })}>在复盘中打开</button>
          </div>
        );
      })}
    </div>
  );
}

function Activity({ step, runId, evidenceAttemptId, onSubmit, disabled }: { step: StepDef; runId: string; evidenceAttemptId: string | null; onSubmit: (r: Record<string, unknown>, assistance?: string[]) => void; disabled: boolean }) {
  const app = useApp();
  const p = step.params as Record<string, unknown>;
  const [answers, setAnswers] = useState<number[]>([]);
  const [text, setText] = useState('');
  const assist = useRef<string[]>([]);
  const play = (id: string, rate?: number) => { void recordLearningExposure(id, 'lesson', runId); if (rate) assist.current.push('slow'); speak(getQuestion(id).text, { rate, testQuestionId: id }); };

  switch (step.kind) {
    case 'explanation': {
      const rs = app.skillEvidence.filter((e) => e.metricId === 'rs.ordered_match' && e.applicability.diagnosis);
      const lowTrust = rs.slice(-3).some((e) => e.confidence === 'low') || app.classifications.some((c) => c.attemptId === evidenceAttemptId && c.reasons.diagnosis.includes('AUDIO_INVALID'));
      return (
        <div className="col">
          <p>{String(p.strategy)}</p>
          {rs.length === 0 ? <p className="small muted">还没有你的 RS 作答，这是一节通用练习。</p> : <p className="small">最近 {Math.min(3, rs.length)} 题的有序内容匹配：{rs.slice(-3).map((e) => `${Math.round(e.value * 100)}%`).join(' / ')}。点右上角“证据”查看对齐。</p>}
          <div className="row">
            <button className="primary" disabled={disabled} onClick={() => onSubmit({ needsRecapture: false })}>我看过证据了，继续</button>
            <button disabled={disabled} onClick={() => onSubmit({ needsRecapture: true })}>{lowTrust ? '录音/识别好像有问题，先检查' : '录音有问题，先检查麦克风'}</button>
          </div>
        </div>
      );
    }
    case 'listen_choice': {
      const pairs = p.pairs as { itemId: string; options: string[] }[];
      return (
        <div className="col">
          {pairs.map((pair, i) => (
            <fieldset key={i} className="col">
              <legend>第 {i + 1} 句 <button className="ghost" onClick={() => play(pair.itemId)}>▶ 播放</button></legend>
              {pair.options.map((o, j) => (
                <label key={j} className="row"><input type="radio" name={`p${i}`} checked={answers[i] === j} onChange={() => { const a = [...answers]; a[i] = j; setAnswers(a); }} /><span lang="en">{o}</span></label>
              ))}
            </fieldset>
          ))}
          <button className="primary" disabled={disabled || answers.filter((x) => x != null).length < pairs.length} onClick={() => onSubmit({ answers }, assist.current)}>提交</button>
        </div>
      );
    }
    case 'partial_dictation':
      return (
        <div className="col">
          <div className="row"><button onClick={() => play(String(p.itemId))}>▶ 播放</button><button className="ghost" onClick={() => play(String(p.itemId), 0.7)}>慢速</button></div>
          <label className="col"><span lang="en">{String(p.prefix)} …</span><input value={text} onChange={(e) => setText(e.target.value)} placeholder="写出句尾短语" lang="en" spellCheck={false} /></label>
          <button className="primary" disabled={disabled || !text.trim()} onClick={() => onSubmit({ text }, assist.current)}>提交</button>
        </div>
      );
    case 'chunking':
    case 'shadowing':
      return <SpeakStep step={step} runId={runId} onSubmit={onSubmit} disabled={disabled} play={play} assist={assist} />;
    case 'quiz': {
      const opts = p.options as string[];
      return <div className="col"><p>{String(p.question)}</p>{opts.map((o, i) => <button key={i} disabled={disabled} onClick={() => onSubmit({ choice: i })}>{o}</button>)}</div>;
    }
    case 'flashcard':
      return <FlashStep front={String(p.front)} back={String(p.back)} onSubmit={onSubmit} disabled={disabled} />;
    case 'handoff':
      return <div className="col"><p>{step.why}</p><button className="primary" disabled={disabled} onClick={() => onSubmit({})}>完成课程</button></div>;
  }
}

function FlashStep({ front, back, onSubmit, disabled }: { front: string; back: string; onSubmit: (r: Record<string, unknown>) => void; disabled: boolean }) {
  const [shown, setShown] = useState(false);
  return (
    <div className="col">
      <button className="flashcard" aria-pressed={shown} onClick={() => setShown(true)}>{shown ? back : front}</button>
      {!shown ? <span className="small muted">先回忆，再点击翻面。</span> : (
        <div className="row"><span className="small">自评：</span>{['没想起来', '想起一部分', '完全想起'].map((l, i) => <button key={i} disabled={disabled} onClick={() => onSubmit({ selfRating: i })}>{l}</button>)}</div>
      )}
    </div>
  );
}

function SpeakStep({ step, runId, onSubmit, disabled, play, assist }: { step: StepDef; runId: string; onSubmit: (r: Record<string, unknown>, a?: string[]) => void; disabled: boolean; play: (id: string, rate?: number) => void; assist: React.MutableRefObject<string[]> }) {
  const p = step.params as Record<string, unknown>;
  const q = getQuestion(String(p.itemId));
  const chunks = p.chunks as string[] | undefined;
  const cues = p.cues as string[] | undefined;
  const [cueLevel, setCueLevel] = useState(0); // chunking: 0 = chunks shown, 1 = cue words, 2 = no cues
  const [rec, setRec] = useState<'idle' | 'recording' | 'done'>('idle');
  const [heard, setHeard] = useState('');
  const [typed, setTyped] = useState(false);
  const active = useRef<ActiveRecording | null>(null);
  const showText = p.showText === true;
  const record = async () => {
    setRec('recording');
    const r = await startRecording({ maxMs: 15_000, silenceStopMs: 2500 });
    active.current = r;
    const asr = startTranscriber(q.id);
    const res = await r.done;
    const t = asr ? await asr.stop() : '';
    active.current = null;
    releaseMic();
    setHeard(t);
    setRec('done');
    if (res.endedBy === 'device_error') assist.current.push('device_error');
  };
  const ops = heard ? matchContent(q.text, heard).ops : null;
  void runId;
  return (
    <div className="col">
      <div className="row">
        <button onClick={() => play(q.id)}>▶ 听示范</button>
        <button className="ghost" onClick={() => play(q.id, 0.7)}>慢速</button>
      </div>
      {chunks && (
        <div className="chunks" lang="en">
          {cueLevel === 0 ? chunks.map((c, i) => <span key={i} className="chunk">{c}</span>) : cueLevel === 1 ? cues!.map((c, i) => <span key={i} className="chunk cue">{c}</span>) : <span className="muted small">（提示已移除，凭记忆复述）</span>}
          <div className="row"><button className="ghost" onClick={() => setCueLevel(Math.min(2, cueLevel + 1))} disabled={cueLevel >= 2}>{cueLevel === 0 ? '只看提示词' : '移除提示'}</button></div>
        </div>
      )}
      {showText && <div className="passage" lang="en" style={{ fontSize: 15 }}>{q.text}</div>}
      {!showText && !chunks && <div className="small muted">文本已隐藏：听一次后原速复述。</div>}
      <div className="row">
        {rec !== 'recording' ? <button className="primary" disabled={disabled} onClick={record}>{rec === 'done' ? '重新录' : '● 录音复述'}</button> : <button onClick={() => active.current?.stop('user')}>结束录音</button>}
        <span className="small muted" role="status">{rec === 'recording' ? '录音中…' : rec === 'done' ? (heard ? '已识别' : '没有识别出文字') : ''}</span>
      </div>
      {rec === 'done' && !heard && !typed && <button className="ghost" onClick={() => { setTyped(true); assist.current.push('typed_self_check'); }}>识别不可用：改为键入我说的内容（标记为自查）</button>}
      {typed && <input lang="en" value={heard} onChange={(e) => setHeard(e.target.value)} placeholder="键入你说出的句子" />}
      {ops && <AlignmentView ops={ops} />}
      <button className="primary" disabled={disabled || (!heard.trim() && rec !== 'done')} onClick={() => onSubmit({ transcript: heard, cueLevel }, [...assist.current, ...(cueLevel < 2 && chunks ? [`cue_level_${cueLevel}`] : []), ...(showText ? ['text_shown'] : [])])}>提交本步</button>
    </div>
  );
}
