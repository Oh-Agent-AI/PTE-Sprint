import { useEffect, useState } from 'react';
import { useApp } from '../../app/store';
import { annotateArtifact, ensureStudyKit, kitArtifacts, startLesson } from '../../app/study';
import { db } from '../../storage/db';
import type { StudyArtifact, StudyKit as Kit } from '../../learning/studyKit';
import { speak } from '../../audio/tts';
import { getQuestion } from '../../exams/pte-academic/bank';
import { recordLearningExposure } from '../../app/services';

const KIND_ZH: Record<StudyArtifact['kind'], string> = { note: '笔记', flashcards: '闪卡', audio_drill: '音频练习', quiz: '小测', lesson: '课程' };
const STATUS_ZH: Record<Kit['status'], string> = { draft: '草稿', generating: '生成中', partial: '部分生成', ready: '可用', failed: '失败', archived: '已归档' };

export function StudyKitPage({ kitId, artifactId }: { kitId?: string; artifactId?: string }) {
  const app = useApp();
  const [kits, setKits] = useState<Kit[]>([]);
  const [kit, setKit] = useState<Kit | null>(null);
  const [arts, setArts] = useState<StudyArtifact[]>([]);
  const [open, setOpen] = useState<string | null>(artifactId ?? null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const load = async (id?: string) => {
    const all = (await db.listRows<Kit>('kits')).sort((a, b) => b.createdAt - a.createdAt);
    setKits(all);
    const k = all.find((x) => x.id === (id ?? kitId)) ?? all[0] ?? null;
    setKit(k);
    setArts(k ? await kitArtifacts(k.id) : []);
  };
  useEffect(() => { void load(); }, [kitId]); // eslint-disable-line react-hooks/exhaustive-deps
  const generate = async () => {
    setBusy(true); setErr(null);
    try { const k = await ensureStudyKit({ ownerId: app.profile!.userId, sprintId: app.sprint?.id ?? null, planId: app.sprint?.assessmentPlanId ?? null }); await load(k.id); }
    catch (e) { setErr(`生成失败：${String(e)}。已有内容仍可打开，可重试。`); }
    finally { setBusy(false); }
  };
  const lesson = async (a: StudyArtifact) => {
    const run = await startLesson({ ownerId: app.profile!.userId, definitionId: String(a.body.definitionId), kitId: a.kitId, sprintId: app.sprint?.id ?? null });
    app.go({ name: 'lesson', runId: run.id });
  };
  return (
    <div className="main">
      <div className="row section"><h1>学习包</h1><div className="spacer" />
        <button className="primary" disabled={busy} onClick={generate}>{busy ? '生成中…' : '按最新证据生成 / 更新'}</button></div>
      {err && <div className="notice bad section" role="alert">{err}</div>}
      {!kit ? <div className="card"><p className="muted">还没有学习包。点击上方按钮，会根据你最近的 RS 作答生成；没有证据时会生成一份通用练习。</p></div> : (
        <>
          <div className="card section col">
            <div className="row"><h2 style={{ margin: 0 }}>{kit.generic ? '通用练习 · ' : ''}长句复述：句尾意群</h2>
              <span className={`badge ${kit.status === 'ready' ? 'ok' : kit.status === 'failed' ? 'bad' : 'warn'}`}>{STATUS_ZH[kit.status]}</span>
              <span className="small muted">v{kit.version} · {kit.generatorVersion}</span></div>
            <div><strong>来源：</strong>{kit.generic ? '无个人证据（通用模板）' : `${kit.sourceEvidenceIds.length} 条 RS 作答证据`}</div>
            <div><strong>要解决的问题：</strong>{kit.observation}</div>
            {kit.confidenceNote && <div className="small muted">{kit.confidenceNote}</div>}
            <div className="small">预计用时 {kit.estimatedMinutes} 分钟 · 推荐起点：课程</div>
            {kit.failed.length > 0 && <div className="notice bad small">部分产物生成失败：{kit.failed.map((f) => `${KIND_ZH[f.kind]}（${f.reason}）`).join('；')}</div>}
            {app.sprint?.assessmentPlanId && <div><button className="ghost" onClick={() => app.go({ name: 'retest_brief', planId: app.sprint!.assessmentPlanId! })}>去验证 →</button></div>}
          </div>
          <div className="grid2">
            {arts.map((a) => (
              <div key={a.id} className="card col">
                <div className="row"><span className="badge accent">{KIND_ZH[a.kind]}</span><strong>{a.title}</strong><div className="spacer" />
                  <span className="small muted">{a.reviewStatus === 'generic' ? '通用' : '已校验'} · {a.templateVersion}</span></div>
                {a.kind === 'lesson' ? (
                  <div className="row"><span className="small">{String(a.body.minutes)} 分钟 · 可暂停、可恢复</span><div className="spacer" /><button className="primary" onClick={() => lesson(a)}>开始课程</button></div>
                ) : open === a.id ? <ArtifactBody a={a} /> : <div><button onClick={() => setOpen(a.id)}>打开</button></div>}
                {open === a.id && a.kind !== 'lesson' && (
                  <label className="small col" style={{ gap: 4 }}>私有批注（只有你能看到，不会修改原内容）
                    <textarea defaultValue={a.annotation ?? ''} onBlur={(e) => void annotateArtifact(a.id, e.target.value)} rows={2} />
                  </label>
                )}
              </div>
            ))}
          </div>
          {kits.length > 1 && <p className="small muted section">历史学习包 {kits.length - 1} 份（旧版本保留）。</p>}
        </>
      )}
    </div>
  );
}

function ArtifactBody({ a }: { a: StudyArtifact }) {
  const [flip, setFlip] = useState<Record<number, boolean>>({});
  const [pick, setPick] = useState<number | null>(null);
  const b = a.body as Record<string, unknown>;
  if (a.kind === 'note') {
    const ev = b.evidence as { questionId: string; missed: string[] } | null;
    return (
      <div className="col small">
        <div><strong>观察：</strong>{String(b.observation)}</div>
        <div><strong>策略：</strong>{String(b.strategy)}</div>
        <div><strong>示例（学习题）：</strong><span lang="en">{(b.exampleChunks as string[]).join(' / ')}</span></div>
        {ev && <div className="muted">证据：{ev.questionId} 句尾遗漏 {ev.missed.length} 个词（测评题原文不在学习包中显示）</div>}
      </div>
    );
  }
  if (a.kind === 'flashcards') {
    const cards = b.cards as { front: string; back: string }[];
    return <div className="col">{cards.map((c, i) => (
      <button key={i} className="flashcard" aria-pressed={!!flip[i]} onClick={() => setFlip({ ...flip, [i]: !flip[i] })}><span lang="en">{flip[i] ? c.back : c.front}</span></button>
    ))}<span className="small muted">先回忆，再点击翻面。复习间隔：{(b.intervalDays as number[]).join(' / ')} 天。</span></div>;
  }
  if (a.kind === 'audio_drill') {
    return <div className="row">{(b.itemIds as string[]).map((id, i) => (
      <button key={id} onClick={() => { void recordLearningExposure(id, 'study_kit', a.kitId); speak(getQuestion(id).text, { testQuestionId: id }); }}>▶ 听第 {i + 1} 句</button>
    ))}<span className="small muted" lang="en">{String(b.prompt)}</span></div>;
  }
  if (a.kind === 'quiz') {
    const opts = b.options as string[];
    return <div className="col small"><span lang="en">{String(b.question)}</span>{opts.map((o, i) => (
      <label key={i} className="row"><input type="radio" name={a.id} checked={pick === i} onChange={() => setPick(i)} /> <span lang="en">{o}</span></label>
    ))}{pick != null && <div className={pick === b.answer ? 'notice info' : 'notice'}>{pick === b.answer ? '正确：介词短语 “at the end of the month” 作为一个意群。' : '再想想：句尾的介词短语应作为一个整体。'}</div>}</div>;
  }
  return null;
}
