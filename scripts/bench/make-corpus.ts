/**
 * Build a labelled spoken-answer corpus for scoring evaluation.
 * For every RA/RS question × voice × variant we synthesise what the "learner" said with macOS `say`,
 * and record the ground truth: the exact word sequence spoken. Output: <dir>/corpus.json + wavs.
 *   vite-node scripts/bench/make-corpus.ts -- /tmp/ptebench
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { QUESTION_BANK } from '../../src/exams/pte-academic/bank';
import { tokenize, isFunctionWord } from '../../src/assessment/text';

const dir = process.argv[2] ?? '/tmp/ptebench';
mkdirSync(join(dir, 'wav'), { recursive: true });
const VOICES = ['Samantha', 'Daniel', 'Karen', 'Rishi', 'Eddy (中文（中国大陆）)'];

// Deterministic PRNG so the corpus is reproducible.
let seed = 42;
const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);

const SUBS: Record<string, string> = {
  submit: 'send', moved: 'changed', repeated: 'done', borrow: 'take', announce: 'make', forced: 'made', bring: 'take',
  suggest: 'show', remember: 'learn', extended: 'changed', interpreted: 'explained', start: 'begin', library: 'building',
  students: 'people', university: 'college', popular: 'common', vehicles: 'cars', invention: 'creation', activity: 'exercise',
  rates: 'levels', reefs: 'rocks', companies: 'firms',
};

interface Sample { id: string; qid: string; type: string; voice: string; variant: string; spoken: string[]; wav: string }
const samples: Sample[] = [];
const jobs: (() => Promise<void>)[] = [];

function run(cmd: string, args: string[], timeoutMs: number): Promise<void> {
  return new Promise((res, rej) => execFile(cmd, args, { timeout: timeoutMs, killSignal: 'SIGKILL' }, (e) => (e ? rej(e) : res())));
}
async function synth(voice: string, text: string, aiff: string, wav: string) {
  if (existsSync(wav) && statSync(wav).size > 1000) return; // resumable
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await run('say', ['-v', voice, '-o', aiff, text], 30_000);
      await run('afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav], 15_000);
      return;
    } catch { /* retry */ }
  }
  throw new Error(`synthesis failed: ${aiff}`);
}
const qs = QUESTION_BANK.filter((q) => q.type === 'RS' || q.type === 'RA').slice(0, 20);

for (const q of qs) {
  const ref = tokenize(q.text);
  const variants: Record<string, string[]> = {
    full: ref,
    // drop function words (typical RS error) and ~1 content word
    missing: (() => {
      const out: string[] = [];
      let droppedContent = false;
      for (const w of ref) {
        if (isFunctionWord(w) && rnd() < 0.5) continue;
        if (!isFunctionWord(w) && !droppedContent && rnd() < 0.15) { droppedContent = true; continue; }
        out.push(w);
      }
      return out;
    })(),
    // substitute a content word + truncate the last 30% (incomplete answer)
    partial: (() => {
      const sub = ref.map((w) => SUBS[w] ?? w);
      return sub.slice(0, Math.max(3, Math.ceil(sub.length * 0.7)));
    })(),
  };
  for (const voice of VOICES) {
    for (const [variant, spoken] of Object.entries(variants)) {
      const id = `${q.id}__${voice.split(' ')[0]}__${variant}`;
      const aiff = join(dir, 'wav', `${id}.aiff`);
      const wav = join(dir, 'wav', `${id}.wav`);
      jobs.push(() => synth(voice, spoken.join(' '), aiff, wav));
      samples.push({ id, qid: q.id, type: q.type, voice, variant, spoken, wav });
    }
  }
}
let done = 0;
const workers = Array.from({ length: 6 }, async () => {
  for (let j = jobs.shift(); j; j = jobs.shift()) { await j(); if (++done % 25 === 0) console.log(`${done}/${samples.length}`); }
});
await Promise.all(workers);
writeFileSync(join(dir, 'corpus.json'), JSON.stringify(samples, null, 1));
writeFileSync(join(dir, 'list.txt'), samples.map((s) => `${s.id}\t${s.wav}`).join('\n'));
console.log(`${samples.length} samples → ${dir}`);
