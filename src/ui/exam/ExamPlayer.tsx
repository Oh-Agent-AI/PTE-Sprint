import { useCallback, useEffect, useRef, useState } from 'react';
import { startTranscriber, type LiveTranscriber } from '../../audio/asr';
import { releaseMic, startRecording, type ActiveRecording } from '../../audio/recorder';
import { speak, type SpeakHandle } from '../../audio/tts';
import { createMonotonicClock } from '../../exam-core/clock';
import { newId } from '../../exam-core/ids';
import * as rt from '../../exam-core/session';
import type { ExamSession } from '../../exam-core/types';
import { getQuestion } from '../../exams/pte-academic/bank';
import { ITEM_SPECS } from '../../exams/pte-academic/spec';
import { completeTask, exposureRecords, scoreAnswerNow, scoreSession } from '../../app/services';
import { verifyPaper } from '../../app/blueprints';
import { CommitConflict, DEVICE_CHECK_FRESH_MS } from '../../storage/db';
import { useApp } from '../../app/store';
import { db } from '../../storage/db';
import type { VerifiedOutcome } from '../../assessment/types';
import { OutcomeCard } from '../components/OutcomeCard';
import { debugBus } from '../../debug/DebugPanel';
import { getDebug } from '../../debug/settings';

const clock = createMonotonicClock();
/** One holder id per window: the lease makes a second window read-only for the same session (M2 §08). */
const WINDOW_ID = newId('win');

function fmt(ms: number | null) {
  if (ms == null) return '--:--';
  const s = Math.ceil(ms / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function ExamPlayer({ sessionId, taskRef }: { sessionId: string; taskRef?: { sprintId: string; taskId: string } }) {
  const app = useApp();
  const [session, setSession] = useState<ExamSession | null>(null);
  const [now, setNow] = useState(clock.now());
  const [level, setLevel] = useState(0);
  const [recState, setRecState] = useState<'idle' | 'recording' | 'saving'>('idle');
  const [feedback, setFeedback] = useState<VerifiedOutcome | null>(null);
  const [scoring, setScoring] = useState(false);
  const [finishing, setFinishing] = useState(false);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [readOnly, setReadOnly] = useState<string | null>(null);
  const [startRefused, setStartRefused] = useState<string[] | null>(null);
  const sref = useRef<ExamSession | null>(null);
  const queue = useRef(Promise.resolve());
  const audioStarted = useRef<string | null>(null);
  const recStarted = useRef<string | null>(null);
  const activeRec = useRef<ActiveRecording | null>(null);
  /** "End recording" pressed before the microphone was ready: apply as soon as the recorder starts. */
  const pendingStop = useRef(false);
  /** Set when leaving via 退出练习: suppresses the completion → report navigation and late recorder submits. */
  const exiting = useRef(false);
  const stopRecording = () => { if (activeRec.current) activeRec.current.stop('user'); else pendingStop.current = true; };
  const activeAsr = useRef<LiveTranscriber | null>(null);
  const speakH = useRef<SpeakHandle | null>(null);
  const assistance = useRef<string[]>([]);

  /**
   * Serialised transition: compute → atomic commit (snapshot + events + exposures + recording binding, revision- and
   * lease-checked) → render. The UI never shows a transition the store has not confirmed.
   */
  const apply = useCallback((fn: (s: ExamSession, t: number) => rt.Transition | ExamSession) => {
    queue.current = queue.current.then(async () => {
      const cur = sref.current;
      if (!cur || readOnlyRef.current) return;
      const r = fn(cur, clock.now());
      const tr: rt.Transition = 'session' in r ? r : { session: r, events: [] };
      if (tr.session === cur && tr.events.length === 0) return;
      const newlyExposed = Object.keys(tr.session.exposedAt ?? {}).map(Number).filter((i) => cur.exposedAt?.[i] == null);
      try {
        const saved = await db.commitTransition({
          session: tr.session, events: tr.events, expectedRevision: cur.revision ?? 0, holder: WINDOW_ID,
          exposures: exposureRecords(tr.session, newlyExposed, tr.session.sequence),
        });
        sref.current = saved;
        setSession(saved);
        if (getDebug().enabled) debugBus.publish(saved);
      } catch (e) {
        if (e instanceof CommitConflict && (e.code === 'lease_held' || e.code === 'revision_conflict')) {
          // Another window owns this session (or moved it on): stop writing, reload the stored truth read-only.
          readOnlyRef.current = true;
          setReadOnly(e.code === 'lease_held' ? '此考试正在另一个窗口进行。本窗口为只读，不能提交作答。' : '考试状态已在别处更新，本窗口已停止写入并重新加载。');
          speakH.current?.cancel(); activeRec.current?.stop('user');
          const fresh = await db.getSession(cur.id);
          if (fresh) { sref.current = fresh; setSession(fresh); }
        } else {
          setError(`保存失败，本步未生效：${String(e)}`);
        }
      }
    }).catch((e) => setError(String(e)));
    return queue.current;
  }, []);
  const readOnlyRef = useRef(false);

  // Load + resume.
  useEffect(() => {
    let alive = true;
    (async () => {
      const s = await db.getSession(sessionId);
      if (!s || !alive) return;
      sref.current = s;
      setSession(s);
      setDraft(s.drafts[s.currentIndex] ?? '');
      if (s.status === 'in_progress') {
        // A live window renews its lease; a crashed/reloaded one stops, so its lease lapses within LEASE_MS.
        // Keep trying: take over only once nobody renews (crash recovery), stay read-only while another window is alive.
        let ok = await db.acquireLease(s.id, WINDOW_ID);
        if (!ok) { readOnlyRef.current = true; setReadOnly('此考试正在另一个窗口进行。本窗口为只读，不能提交作答。（若另一窗口已关闭或崩溃，几秒后会自动接管）'); }
        while (!ok && alive) {
          await new Promise((r) => setTimeout(r, 1000));
          ok = alive && await db.acquireLease(s.id, WINDOW_ID);
        }
        if (!alive) return;
        const fresh = await db.getSession(s.id);
        if (!fresh || fresh.status !== 'in_progress') { if (fresh) { sref.current = fresh; setSession(fresh); } return; }
        sref.current = fresh; setSession(fresh);
        readOnlyRef.current = false; setReadOnly(null);
        if (fresh.startedAt != null) await apply((x, t) => rt.resume(x, t));
      }
    })();
    // Renew the lease while this window is alive.
    const renew = setInterval(() => { const c = sref.current; if (c?.status === 'in_progress' && !readOnlyRef.current) void db.acquireLease(c.id, WINDOW_ID); }, 3000);
    const onHide = () => { if (!readOnlyRef.current) void db.releaseLease(sessionId, WINDOW_ID); };
    window.addEventListener('pagehide', onHide);
    return () => {
      alive = false; clearInterval(renew); window.removeEventListener('pagehide', onHide); speakH.current?.cancel(); activeRec.current?.stop('user'); releaseMic();
      if (!readOnlyRef.current) void db.releaseLease(sessionId, WINDOW_ID);
    };
  }, [sessionId, apply]);

  // Clock tick: absolute deadlines, so a throttled background tab catches up on return.
  useEffect(() => {
    const id = setInterval(() => {
      setNow(clock.now());
      const s = sref.current;
      if (s && s.status === 'in_progress' && s.startedAt != null) {
        const due = (s.phaseDeadline != null && clock.now() >= s.phaseDeadline) || (s.wfdBlockDeadline != null && clock.now() >= s.wfdBlockDeadline);
        if (due) void apply((x, t) => rt.tick(x, t));
      }
    }, 100);
    const vis = () => { void apply((x, t) => rt.windowVisibility(x, document.hidden, t)); void apply((x, t) => rt.tick(x, t)); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', vis); };
  }, [apply]);

  const item = session ? session.blueprint.items[session.currentIndex] : null;
  const question = item ? getQuestion(item.questionId) : null;
  const key = session && item ? `${session.currentIndex}:${session.attemptIds[session.currentIndex]}` : '';

  // Stimulus playback (once per attempt).
  useEffect(() => {
    if (!session || session.phase !== 'stimulus' || !question) return;
    if (audioStarted.current === key) return;
    audioStarted.current = key;
    const ref: rt.CallbackRef = { index: session.currentIndex, attemptId: session.attemptIds[session.currentIndex] };
    const h = speak(question.text, { testQuestionId: question.id });
    speakH.current = h;
    // Only a real `ended` advances normally. error/watchdog → anomaly path (item flagged AUDIO_INVALID, not replayed);
    // cancelled (we left, or the item changed) never advances. The ref discards late callbacks from an old item.
    void h.done.then((r) => {
      if (r === 'cancelled') return;
      if (r === 'ended') void apply((x, t) => rt.audioCompleted(x, t, ref));
      else { setError(r === 'error' ? '音频播放失败：本题已标记为音频异常，不计入基线/复测。' : '音频没有正常结束（超时）：本题已标记为音频异常。'); void apply((x, t) => rt.audioFailed(x, t, r, ref)); }
    });
  }, [session, question, key, apply]);

  const finishRecording = useCallback(async (idx: number, attemptKey: string, rec: ActiveRecording, asr: LiveTranscriber | null) => {
    const res = await rec.done;
    setRecState('saving');
    const transcript = asr ? await asr.stop() : '';
    const cur = sref.current;
    const attemptId = attemptKey.split(':')[1];
    if (!cur || recStarted.current !== attemptKey || exiting.current || cur.status !== 'in_progress') {
      // Late recorder from an earlier item/attempt: log it, never submit or store its media.
      if (cur && cur.status === 'in_progress' && !exiting.current) void apply((x, t) => rt.submit(x, idx, { kind: 'audio', recordingId: null, durationMs: 0, endedBy: 'user' }, t, [], attemptId));
      setRecState('idle'); return;
    }
    let recordingId: string | null = null;
    if (res.blob) {
      // Written as `temp`; bound to the answer inside the submit commit. Orphans are collected at startup.
      recordingId = newId('rec');
      await db.saveRecording(recordingId, res.blob, { sessionId: cur.id, attemptId, mime: res.mime, createdAt: Date.now() });
    }
    activeRec.current = null; activeAsr.current = null;
    setRecState('idle'); setLevel(0);
    if (res.error) setError(`录音设备异常：${res.error}。本题已标记，不计入基线/复测。`);
    await apply((x, t) => rt.submit(x, idx, {
      kind: 'audio', recordingId, durationMs: Math.round(res.durationMs), endedBy: res.endedBy, liveTranscript: transcript || undefined,
    }, t, assistance.current, attemptId));
  }, [apply]);

  // Recording for spoken items.
  useEffect(() => {
    if (!session || session.phase !== 'answering' || !item || item.type === 'WFD') return;
    if (recStarted.current === key || session.answers[session.currentIndex]) return;
    recStarted.current = key;
    const spec = ITEM_SPECS[item.type];
    const maxMs = Math.max(500, (session.phaseDeadline ?? clock.now() + (spec.maxRecordMs ?? 15000)) - clock.now());
    const idx = session.currentIndex;
    setRecState('recording');
    pendingStop.current = false;
    void startRecording({ maxMs, silenceStopMs: spec.silenceStopMs ?? 3000, onLevel: setLevel }).then((rec) => {
      activeRec.current = rec;
      activeAsr.current = startTranscriber(item.questionId);
      void finishRecording(idx, key, rec, activeAsr.current);
      if (pendingStop.current) { pendingStop.current = false; rec.stop('user'); }
    });
  }, [session, item, key, finishRecording]);

  // Practice feedback after each submission.
  useEffect(() => {
    if (!session || session.mode !== 'practice' || session.phase !== 'submitted') { setFeedback(null); return; }
    const ans = session.answers[session.currentIndex];
    if (!ans) return;
    setScoring(true);
    void scoreAnswerNow(session, ans.attempt_id).then((o) => { setFeedback(o); setScoring(false); });
  }, [session?.phase, session?.currentIndex, session?.mode, session?.answers]); // eslint-disable-line react-hooks/exhaustive-deps

  // Reset per-item UI.
  useEffect(() => { setDraft(session?.drafts[session.currentIndex] ?? ''); assistance.current = []; }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  // Completion → score → review.
  useEffect(() => {
    if (!session || session.phase !== 'completed' || finishing || exiting.current) return;
    setFinishing(true);
    releaseMic();
    void (async () => {
      if (taskRef) await completeTask(taskRef.sprintId, taskRef.taskId, session.id);
      // Scoring (incl. on-device speech recognition) runs in the background; the report shows "处理中" until done.
      void scoreSession(session);
      app.go({ name: 'review', sessionId: session.id });
    })();
  }, [session, finishing, taskRef, app]);

  if (!session || !item || !question) return <div className="exam"><div className="exam-body">加载中…</div></div>;
  const spec = ITEM_SPECS[item.type];
  const strict = session.mode === 'strict';
  const remaining = rt.remainingMs(session, now);
  const blockRemaining = session.wfdBlockDeadline != null ? Math.max(0, session.wfdBlockDeadline - now) : null;
  const total = session.blueprint.items.length;

  /** Strict start gate: valid device check + paper lock (versions/hashes) — otherwise refused and logged. */
  const startExam = async () => {
    const reasons: string[] = [];
    if (strict) {
      const pc = app.profile?.deviceCheck;
      if (!pc) reasons.push('device_check_missing');
      else if (Date.now() - pc.passedAt > DEVICE_CHECK_FRESH_MS) reasons.push('device_check_stale');
      reasons.push(...verifyPaper(session.blueprint));
    }
    setStartRefused(reasons.length ? reasons : null);
    await apply((x, t) => rt.start(x, t, { ok: reasons.length === 0, reasons }));
  };

  /** Leave early: keep + score what was submitted, never resume this session. */
  const exitPractice = async () => {
    exiting.current = true;
    stopRecording();
    speakH.current?.cancel();
    await apply((x, t) => rt.abandon(x, t));
    const done = sref.current;
    if (done && Object.keys(done.answers).length) void scoreSession(done);
    app.go({ name: 'learn' });
  };

  const onNext = async () => {
    const s = sref.current!;
    if (s.phase === 'answering' && item.type !== 'WFD') { stopRecording(); return; }
    if (s.phase === 'answering' && item.type === 'WFD') {
      await apply((x, t) => rt.submit(x, x.currentIndex, { kind: 'text', text: draft, endedBy: 'user' }, t, assistance.current));
      if (strict) await apply((x, t) => rt.next(x, t));
      return;
    }
    if (s.phase === 'submitted') await apply((x, t) => rt.next(x, t));
  };

  const header = (
    <div className="exam-top">
      <strong>PTE Sprint</strong>
      <span>{session.blueprint.title}</span>
      <span className="badge" style={{ background: 'transparent', color: '#fff' }}>{strict ? '严格模式' : '练习模式'}</span>
      {session.timeScale && <span className="badge warn">调试计时 ×{session.timeScale} · 不计入能力档案</span>}
      <div className="spacer" />
      <span>{spec.name} · 第 {session.currentIndex + 1} / {total} 题</span>
      {blockRemaining != null && item.type === 'WFD' && <span className="timer">听写剩余 {fmt(blockRemaining)}</span>}
    </div>
  );

  if (session.phase === 'preflight') {
    return (
      <div className="exam">
        {header}
        <div className="exam-body col">
          <h1>{session.blueprint.title}</h1>
          <p className="muted">共 {total} 题 · 规则版本 {session.specVersion} · 题库 {session.blueprint.bankVersion ?? 'legacy'} · 试卷 {session.blueprint.paperHash ?? '—'}</p>
          {readOnly && <div className="notice bad" role="alert">{readOnly}</div>}
          {startRefused && <div className="notice bad" role="alert">无法开始严格考试：{startRefused.map((r) => ({ device_check_missing: '尚未通过设备检测', device_check_stale: '设备检测已超过 7 天，请重新检测', paper_hash_mismatch: '试卷校验失败' } as Record<string, string>)[r] ?? r).join('；')}。<button className="ghost" onClick={() => app.go({ name: 'device' })}>去设备检测</button></div>}
          {strict ? (
            <div className="notice">严格模式：开始后计时不会暂停；音频只播放一次；不能重做；AI 教练、提示与解析全部关闭。切换窗口会被记录。考试结束后统一生成报告。</div>
          ) : (
            <div className="notice info">练习模式：可跳过准备、重播音频、重试，每题完成后立即显示反馈。练习结果会记录所使用的辅助。</div>
          )}
          <div className="card flat">
            <h3>本次包含</h3>
            {(['RA', 'RS', 'WFD'] as const).filter((t) => session.blueprint.items.some((i) => i.type === t)).map((t) => (
              <div key={t} style={{ marginBottom: 8 }}>
                <strong>{ITEM_SPECS[t].name}（{ITEM_SPECS[t].nameZh}）× {session.blueprint.items.filter((i) => i.type === t).length}</strong>
                <ul className="small muted" style={{ margin: '4px 0' }}>{ITEM_SPECS[t].rulesZh.map((r) => <li key={r}>{r}</li>)}</ul>
              </div>
            ))}
          </div>
          <div className="row">
            <button onClick={() => app.go({ name: 'test' })}>返回</button>
            <button className="primary" disabled={!!readOnly} onClick={startExam}>开始</button>
          </div>
        </div>
      </div>
    );
  }

  if (session.phase === 'completed') {
    return <div className="exam">{header}<div className="exam-body"><h2>考试已完成</h2><p>正在保存与评分，请稍候…评分失败不会影响已提交答案。</p></div></div>;
  }

  const answered = session.answers[session.currentIndex];
  let status: React.ReactNode = null;
  if (item.type !== 'WFD') {
    const label = session.phase === 'prepare' ? `准备中 · ${fmt(remaining)} 后开始录音`
      : session.phase === 'pre_audio' ? `音频将在 ${fmt(remaining)} 后开始`
      : session.phase === 'stimulus' ? '正在播放音频…'
      : session.phase === 'answering' ? (recState === 'saving' ? '正在保存录音…' : `录音中 · 剩余 ${fmt(remaining)}`)
      : '已完成';
    const span = session.phase === 'answering' && session.phaseEnteredAt && session.phaseDeadline ? (now - session.phaseEnteredAt) / (session.phaseDeadline - session.phaseEnteredAt) : 0;
    status = (
      <div className="statusbox">
        <div className="small muted">Recorded Answer</div>
        <div><strong>{label}</strong></div>
        <div className="meter" style={{ marginTop: 8 }}><span style={{ width: `${Math.min(100, level * 400)}%` }} /></div>
        {session.phase === 'answering' && <div className="progress"><span style={{ width: `${Math.min(100, span * 100)}%` }} /></div>}
      </div>
    );
  } else {
    status = (
      <div className="statusbox">
        <div className="small muted">Audio</div>
        <strong>{session.phase === 'pre_audio' ? `音频将在 ${fmt(remaining)} 后开始` : session.phase === 'stimulus' ? '正在播放…' : '播放结束'}</strong>
      </div>
    );
  }

  const instruction = item.type === 'RA'
    ? 'Look at the text below. In 35 seconds, you must read this text aloud as naturally and clearly as possible. You have 40 seconds to read aloud.'
    : item.type === 'RS'
      ? 'You will hear a sentence. Please repeat the sentence exactly as you hear it. You will hear the sentence only once.'
      : 'You will hear a sentence. Type the sentence in the box below exactly as you hear it. Write as much of the sentence as you can. You will hear the sentence only once.';

  return (
    <div className="exam">
      {header}
      <div className="exam-body">
        <div className="instruction">{instruction}</div>
        {status}
        {item.type === 'RA' && <div className="passage">{question.text}</div>}
        {item.type === 'WFD' && (
          <textarea
            className="wfd-input"
            value={answered && answered.answer.kind === 'text' ? answered.answer.text : draft}
            disabled={!!answered || session.phase === 'pre_audio' || session.phase === 'stimulus' && strict}
            spellCheck={false} autoCorrect="off" autoCapitalize="off" autoComplete="off"
            onChange={(e) => { setDraft(e.target.value); void apply((x) => rt.saveDraft(x, e.target.value)); }}
            placeholder={session.phase === 'answering' ? '在此输入听到的句子' : ''}
          />
        )}
        {item.type === 'WFD' && <div className="small muted" style={{ marginTop: 6 }}>Total word count: {draft.trim() ? draft.trim().split(/\s+/).length : 0}</div>}
        {readOnly && <div className="notice bad" role="alert" style={{ marginTop: 14 }}>{readOnly}</div>}
        {error && <div className="notice bad" role="alert" style={{ marginTop: 14 }}>{error}</div>}

        {!strict && (
          <div className="card flat" style={{ marginTop: 22 }}>
            <div className="row">
              <strong>练习辅助</strong>
              <span className="small muted">（严格模式中不可用）</span>
              <div className="spacer" />
              {(session.phase === 'prepare' || session.phase === 'pre_audio') && (
                <button onClick={() => { assistance.current.push('skip_prepare'); void apply((x, t) => rt.skipPrepare(x, t)); }}>跳过等待</button>
              )}
              {item.type !== 'RA' && (
                <button onClick={() => { assistance.current.push('replay'); speak(question.text, { testQuestionId: question.id }); }}>重播音频</button>
              )}
              {item.type !== 'RA' && <button onClick={() => { assistance.current.push('slow_replay'); speak(question.text, { rate: 0.7 }); }}>慢速播放</button>}
              {session.phase === 'submitted' && (
                <button onClick={() => { recStarted.current = null; audioStarted.current = null; setFeedback(null); void apply((x, t) => rt.retryItem(x, t)); }}>重试本题</button>
              )}
            </div>
            {session.phase === 'submitted' && (
              <div style={{ marginTop: 12 }}>
                {scoring && <p className="muted">评分中…</p>}
                {feedback && <OutcomeCard o={feedback} compact />}
                {feedback && item.type !== 'WFD' && <p className="small muted" style={{ marginTop: 8 }}>参考原文：{question.text}</p>}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="exam-bottom">
        <span className="small muted">{strict ? '计时进行中，不能暂停' : '练习模式'}</span>
        <div className="spacer" />
        {!strict && <button onClick={exitPractice}>退出练习</button>}
        <button
          className="primary"
          disabled={!(session.phase === 'submitted' || (session.phase === 'answering' && recState !== 'saving'))}
          onClick={onNext}
        >{session.phase === 'answering' && item.type !== 'WFD' ? '结束录音' : session.currentIndex === total - 1 && (session.phase === 'submitted' || item.type === 'WFD') ? '完成' : 'Next'}</button>
      </div>
    </div>
  );
}
