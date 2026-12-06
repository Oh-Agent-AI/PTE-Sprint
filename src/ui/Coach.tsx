import { useApp, pct } from '../app/store';
import { prioritize } from '../sprint/engine';
import { SKILL_LABELS } from '../exams/pte-academic/spec';

/**
 * Rule-based coach panel (read-only). Uses learner evidence; never writes attempts
 * or scores and is not rendered during exams.
 */
export function Coach() {
  const app = useApp();
  if (!app.profile) return null;
  const pri = prioritize(app.profile.goal, app.skills, app.reviews, new Date()).slice(0, 3);
  const recentErrors = app.evidence.slice(-12).flatMap((o) => o.errors).filter((e) => e.code !== 'transcript_unavailable');
  const freq = new Map<string, number>();
  for (const e of recentErrors) freq.set(e.code, (freq.get(e.code) ?? 0) + 1);
  const top = [...freq.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const labels: Record<string, string> = {
    missed_function_word: '漏功能词', missed_content_word: '漏实词', misspelling: '拼写错误', word_substitution: '替换词', extra_words: '多余词',
    no_response: '无作答', late_start: '开口延迟', long_pauses: '长停顿', incomplete_response: '复述不完整',
  };
  const hasData = app.evidence.length > 0;
  const debugOnly = !hasData && app.outcomes.length > 0;

  return (
    <aside className="coach col">
      <h2>教练建议</h2>
      {!hasData ? (
        <p className="small muted">{debugOnly ? '目前只有调试计时的作答，它们不计入证据。用真实计时完成一次测试后，这里会显示优先事项和依据。' : '还没有作答证据。完成入门诊断后，这里会显示优先事项和依据。'}</p>
      ) : (
        <>
          <div className="col" style={{ gap: 6 }}>
            <strong className="small">优先事项</strong>
            {pri.map((p) => (
              <div key={p.skill} className="small"><strong>{SKILL_LABELS[p.skill]}</strong><div className="muted">{p.reason}</div></div>
            ))}
          </div>
          <div className="col" style={{ gap: 6 }}>
            <strong className="small">近期错误模式（最近 12 题）</strong>
            {top.length === 0 ? <span className="small muted">未发现重复的错误模式。</span> : top.map(([c, n]) => (
              <div key={c} className="small">{labels[c] ?? c} × {n}</div>
            ))}
          </div>
          <div className="col" style={{ gap: 6 }}>
            <strong className="small">依据</strong>
            <span className="small muted">基于 {app.evidence.length} 条评分记录；有效练习分平均 {pct(avg(app.evidence.map((o) => o.practice_score)))}。诊断是推断，证据不足时会要求更多测试。</span>
          </div>
        </>
      )}
      <div className="notice small" style={{ marginTop: 'auto' }}>教练只在学习和复盘阶段可用；严格测试中完全关闭。</div>
    </aside>
  );
}

function avg(xs: (number | null)[]): number | null {
  const v = xs.filter((x): x is number => x != null);
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null;
}
