import type { ContentOp } from '../../assessment/content';

export function AlignmentView({ ops }: { ops: ContentOp[] }) {
  return (
    <div style={{ lineHeight: 2 }}>
      {ops.map((o, i) => {
        if (o.op === 'match') return <span key={i} className="word match">{o.ref}</span>;
        if (o.op === 'del') return <span key={i} className="word del" title="遗漏">{o.ref}</span>;
        if (o.op === 'near') return <span key={i} className="word near" title={`识别为 “${o.hyp}”，与原词发音接近，按半分计`}>{o.ref}<span className="small">≈</span></span>;
        if (o.op === 'sub') return <span key={i} className="word sub" title={`原文：${o.ref}`}>{o.hyp}<span className="small"> ({o.ref})</span></span>;
        return <span key={i} className="word ins" title="多出">+{o.hyp}</span>;
      })}
      <div className="small muted">图例：<span className="word del">遗漏</span> <span className="word sub">不一致</span> <span className="word ins">+多出</span> <span className="word near">发音接近≈</span></div>
    </div>
  );
}
