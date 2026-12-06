// Print reference words wrongly flagged missing (said by the learner, not matched by the scorer).
import { readFileSync } from 'node:fs';
import { getQuestion } from '../../src/exams/pte-academic/bank';
import { matchContent } from '../../src/assessment/content';
import { normalizeForSpeech } from '../../src/assessment/normalize';
import { alignWords } from '../../src/assessment/text';
const dir = process.argv[2] ?? '/tmp/ptebench';
const corpus = JSON.parse(readFileSync(`${dir}/corpus.json`, 'utf8'));
const asr = new Map(readFileSync(`${dir}/asr.jsonl`, 'utf8').trim().split('\n').map((l) => { const j = JSON.parse(l); return [j.id, j.r]; }));
const counts = new Map<string, number>();
for (const c of corpus) {
  if (c.voice.startsWith('Eddy')) continue;
  const r = asr.get(c.id);
  const m = matchContent(getQuestion(c.qid).text, r.text ?? '', r.segments?.map((s: { conf: number }) => s.conf));
  const truth = alignWords(normalizeForSpeech(getQuestion(c.qid).text), normalizeForSpeech(c.spoken.join(' ')));
  const said = new Set<number>(); let i = 0;
  for (const o of truth) { if (o.op === 'match') said.add(i); if (o.op !== 'ins') i++; }
  i = 0;
  for (const o of m.ops) {
    if (o.op === 'ins') continue;
    if (o.op !== 'match' && o.op !== 'near' && said.has(i)) {
      const k = o.op === 'sub' ? `${o.ref}→${o.hyp}` : `-${o.ref}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
      if (process.argv.includes("--ids")) console.log(c.id, k, "|", r.text);
    }
    i++;
  }
}
console.log([...counts.entries()].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${v}× ${k}`).join('\n'));
