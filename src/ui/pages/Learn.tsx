import { useState } from 'react';
import { createTest } from '../../app/actions';
import { useApp } from '../../app/store';
import { QUESTION_BANK } from '../../exams/pte-academic/bank';
import { ITEM_SPECS, type ItemType } from '../../exams/pte-academic/spec';

const LESSONS: Record<ItemType, { goal: string; tips: string[]; mistakes: string[] }> = {
  RA: {
    goal: '考察朗读的内容完整、发音与流利度。',
    tips: ['准备时间先按意群划分停顿（逗号、连词、介词短语前）。', '保持稳定语速，宁可略慢也不要回读。', '遇到不会的词按拼读规则读出，不要停下来。'],
    mistakes: ['录音开始后迟迟不开口，触发静音自动结束。', '读错后反复回读，造成长停顿。', '吞掉冠词和词尾 -s / -ed。'],
  },
  RS: {
    goal: '考察短句记忆与复述，同时计入口语与听力。',
    tips: ['把句子听成 3–4 个意群，而不是逐词记。', '先保住句子主干（主语 + 动词 + 宾语），再补细节。', '音频结束立刻开口，语调自然。'],
    mistakes: ['漏掉功能词：the / a / has / been / will。', '只复述前半句。', '犹豫过久导致录音结束。'],
  },
  WFD: {
    goal: '考察听写，按拼写正确的词计分，同时计入写作与听力。',
    tips: ['边听边记首字母或缩写，再立刻还原整句。', '检查主谓一致、单复数、时态词尾。', '不确定的词也要写，写错不扣分。'],
    mistakes: ['拼写错误（双写字母、-tion/-sion）。', '漏写冠词或介词。', '把句子改写成自己的说法。'],
  },
};

export function Learn() {
  const app = useApp();
  const [open, setOpen] = useState<ItemType | null>('RS');
  const [msg, setMsg] = useState<string | null>(null);
  const seen = new Set(app.sessions.flatMap((s) => Object.values(s.answers).map((a) => a.questionId)));
  // Question bank = learning pool only (reserved assessment items are never practised here).

  const practice = async (type: ItemType, count: number, unseen = false) => {
    const { sessionId } = await createTest(app.profile!.userId, { kind: 'practice', mode: 'practice', counts: { [type]: count }, requireUnseen: unseen, title: `${ITEM_SPECS[type].name} 练习` });
    if (!sessionId) { setMsg('没有可用的未见题了。可以关闭“仅未见题”继续练习。'); return; }
    app.go({ name: 'exam', sessionId });
  };
  const timed = async (type: ItemType) => {
    if (!app.profile!.deviceCheck) { setMsg('严格限时测试需要先完成设备检测。'); return; }
    const { sessionId } = await createTest(app.profile!.userId, { kind: 'type_timed', mode: 'strict', counts: { [type]: 3 }, title: `${ITEM_SPECS[type].name} 限时测试` });
    if (sessionId) app.go({ name: 'exam', sessionId });
  };

  return (
    <div className="main">
      <h1>Learn</h1>
      <p className="muted section">题型课程 → 练习（可重播、重试、立即反馈）→ 无提示限时测试。练习使用学习题库；限时测试和复测使用独立的测评题池，二者不会混用。</p>
      {msg && <div className="notice section">{msg} <button className="ghost" onClick={() => setMsg(null)}>知道了</button></div>}
      <div className="col">
        {(['RA', 'RS', 'WFD'] as const).map((t) => {
          const total = QUESTION_BANK.filter((q) => q.type === t && q.pool === 'learning').length;
          const done = QUESTION_BANK.filter((q) => q.type === t && q.pool === 'learning' && seen.has(q.id)).length;
          const spec = ITEM_SPECS[t];
          return (
            <div key={t} className="card col">
              <div className="row">
                <h2 style={{ margin: 0 }}>{spec.name} <span className="muted">· {spec.nameZh}</span></h2>
                <span className="badge">{done}/{total} 已练</span>
                <div className="spacer" />
                <button className="ghost" onClick={() => setOpen(open === t ? null : t)}>{open === t ? '收起课程' : '展开课程'}</button>
              </div>
              {open === t && (
                <div className="grid3">
                  <div><h3>规则</h3><ul className="small">{spec.rulesZh.map((r) => <li key={r}>{r}</li>)}</ul><p className="small muted">{LESSONS[t].goal}</p></div>
                  <div><h3>方法</h3><ul className="small">{LESSONS[t].tips.map((r) => <li key={r}>{r}</li>)}</ul></div>
                  <div><h3>常见错误</h3><ul className="small">{LESSONS[t].mistakes.map((r) => <li key={r}>{r}</li>)}</ul></div>
                </div>
              )}
              <div className="row">
                <button className="primary" onClick={() => practice(t, 3)}>练习 3 题</button>
                <button onClick={() => practice(t, 3, true)}>练习未见题</button>
                <button onClick={() => timed(t)}>限时测试（严格）</button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
