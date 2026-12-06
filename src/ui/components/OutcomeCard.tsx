import { Fragment } from 'react';
import type { VerifiedOutcome } from '../../assessment/types';
import { pct } from '../../app/store';
import { AlignmentView } from './Words';

const STATUS: Record<VerifiedOutcome['verification_status'], [string, string]> = {
  verified: ['ok', '已评估'], partial: ['warn', '部分评估'], failed: ['bad', '无法评估'], pending: ['', '处理中'],
};

export function fmtMetric(v: number | null, unit: string): string {
  if (v == null) return '—';
  if (unit === 'ratio') return pct(v);
  if (unit === 'ms') return `${(v / 1000).toFixed(1)}s`;
  if (unit === 'count' || unit === 'words') return String(v);
  return `${v} ${unit}`;
}

export function OutcomeCard({ o, compact }: { o: VerifiedOutcome; compact?: boolean }) {
  const [cls, label] = STATUS[o.verification_status];
  return (
    <div className="col">
      <div className="row">
        <span className={`badge ${cls}`}>{label}</span>
        <span className="badge">置信度 {o.confidence}</span>
        <strong style={{ fontSize: 18 }}>{o.practice_score == null ? '—' : pct(o.practice_score)}</strong>
        <span className="small muted">练习分（内部尺度，非 PTE 官方分）</span>
      </div>
      {o.invalid_reason && <div className="notice">{o.invalid_reason}</div>}
      {o.alignment && <AlignmentView ops={o.alignment} />}
      {!compact && (
        <dl className="kv">
          {o.metrics.map((m) => (<Fragment key={m.key}><dt>{m.label}</dt><dd>{m.unit === 'text' ? <em>{m.note || '（空）'}</em> : <>{fmtMetric(m.value, m.unit)}{m.key === 'fluency_index' && m.note && <span className="small muted"> · {m.note}</span>}</>}</dd></Fragment>))}
        </dl>
      )}
      {o.errors.length > 0 && (
        <div className="col" style={{ gap: 4 }}>
          <strong className="small">可观察事实</strong>
          {o.errors.map((e, i) => (
            <div key={i} className="small">• {e.fact}{e.words?.length ? <span className="muted">：{e.words.join('，')}</span> : null}</div>
          ))}
        </div>
      )}
      {!compact && <div className="small muted">rubric {o.rubric_version} · evaluator {o.evaluator_version} · revision {o.revision}</div>}
    </div>
  );
}
