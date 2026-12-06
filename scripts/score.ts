/**
 * Try the scoring engine from the terminal.
 *   npm run score -- <questionId> "<your answer or transcript>"
 *   npm run score -- list            # show all question ids
 * WFD: the text is your typed answer. RA/RS: the text is treated as a speech transcript,
 * with a typical clean recording assumed for fluency (override with --onset=ms --pauses=n).
 */
import { QUESTION_BANK, getQuestion } from '../src/exams/pte-academic/bank';
import { scoreAttempt } from '../src/assessment/score';
import type { SubmittedAnswer } from '../src/exam-core/types';

const args = process.argv.slice(2);
const flags = Object.fromEntries(args.filter((a) => a.startsWith('--')).map((a) => a.slice(2).split('=')));
const [id, text = ''] = args.filter((a) => !a.startsWith('--'));
if (!id || id === 'list') {
  for (const q of QUESTION_BANK) console.log(`${q.id.padEnd(8)} ${q.text}`);
  process.exit(0);
}
const q = getQuestion(id);
const answer: SubmittedAnswer = q.type === 'WFD'
  ? { attempt_id: 'cli', itemIndex: 0, questionId: q.id, type: q.type, answer: { kind: 'text', text, endedBy: 'user' }, submittedAt: 0, answeringMs: 10000, assistance: [] }
  : { attempt_id: 'cli', itemIndex: 0, questionId: q.id, type: q.type, answer: { kind: 'audio', recordingId: 'cli', durationMs: 8000, endedBy: 'silence' }, submittedAt: 0, answeringMs: 8000, assistance: [] };
const audio = q.type === 'WFD' ? null : {
  durationMs: 8000, onsetMs: Number(flags.onset ?? 700), voicedRatio: 0.8,
  longPauses: Number(flags.pauses ?? 0), peakLevel: 0.4, speechLevel: 0.1,
};
const o = scoreAttempt({ session_id: 'cli', answer, question: q, audio, transcript: text && q.type !== 'WFD' ? { text, source: 'self_check' } : null, now: Date.now() });

console.log(`\n题目 ${q.id} (${q.type})：${q.text}`);
console.log(`你的输入：${text || '（空）'}\n`);
console.log(`状态：${o.verification_status}  置信度：${o.confidence}  练习分：${o.practice_score == null ? '—' : Math.round(o.practice_score * 100) + '%'}`);
if (o.invalid_reason) console.log(`说明：${o.invalid_reason}`);
for (const m of o.metrics) console.log(`  ${m.label}: ${m.value}${m.unit === 'ratio' ? '' : ' ' + m.unit}`);
if (o.alignment) console.log('对齐：' + o.alignment.map((a) => a.op === 'match' ? a.ref : a.op === 'del' ? `[-${a.ref}]` : a.op === 'sub' ? `[${a.ref}→${a.hyp}]` : a.op === 'near' ? `[${a.ref}≈${a.hyp}]` : `[+${a.hyp}]`).join(' '));
for (const e of o.errors) console.log(`  • ${e.fact}${e.words ? ' ' + e.words.join(', ') : ''}`);
