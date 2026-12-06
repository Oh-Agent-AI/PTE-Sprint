import { testHooks } from '../testing/hooks';
/**
 * Stimulus audio via the platform speech synthesizer (no recorded audio assets in M1).
 * `speak` resolves when playback ends; a watchdog resolves anyway if the engine never
 * fires `onend`, so the exam state machine can never hang on a missing callback.
 */
export interface SpeakHandle { done: Promise<'ended' | 'watchdog' | 'error' | 'cancelled'>; cancel(): void }

export function ttsAvailable(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

function pickVoice(): SpeechSynthesisVoice | undefined {
  const voices = window.speechSynthesis.getVoices();
  const prefs = [/en-(AU|GB)/i, /en-US/i, /^en/i];
  for (const p of prefs) {
    const v = voices.find((x) => p.test(x.lang) && /premium|enhanced|natural/i.test(x.name)) ?? voices.find((x) => p.test(x.lang));
    if (v) return v;
  }
  return undefined;
}

export function warmUpVoices(): Promise<void> {
  if (!ttsAvailable()) return Promise.resolve();
  if (speechSynthesis.getVoices().length) return Promise.resolve();
  return new Promise((r) => {
    const t = setTimeout(r, 1500);
    speechSynthesis.onvoiceschanged = () => { clearTimeout(t); r(); };
  });
}


export function speak(text: string, opts: { rate?: number; testQuestionId?: string } = {}): SpeakHandle {
  const hooks = testHooks();
  if (hooks?.stimulus && opts.testQuestionId) {
    const sim = hooks.stimulus(opts.testQuestionId);
    let cancelled = false;
    let fire!: (v: 'ended' | 'watchdog' | 'error' | 'cancelled') => void;
    const done = new Promise<'ended' | 'watchdog' | 'error' | 'cancelled'>((r) => { fire = r; });
    const t = setTimeout(() => { if (!cancelled) fire(sim.result); }, sim.ms ?? 800);
    return { done, cancel() { cancelled = true; clearTimeout(t); fire('cancelled'); } };
  }
  if (!ttsAvailable()) {
    return { done: Promise.resolve('error'), cancel() {} };
  }
  const synth = window.speechSynthesis;
  synth.cancel();
  const u = new SpeechSynthesisUtterance(text);
  const voice = pickVoice();
  if (voice) u.voice = voice;
  u.lang = voice?.lang ?? 'en-GB';
  u.rate = opts.rate ?? 0.95;
  let settle!: (v: 'ended' | 'watchdog' | 'error' | 'cancelled') => void;
  const done = new Promise<'ended' | 'watchdog' | 'error' | 'cancelled'>((r) => { settle = r; });
  let settled = false;
  const finish = (v: 'ended' | 'watchdog' | 'error' | 'cancelled') => { if (!settled) { settled = true; clearTimeout(wd); settle(v); } };
  // ~2.6 words/sec at rate 1, generous margin.
  const words = text.split(/\s+/).length;
  const wd = setTimeout(() => finish('watchdog'), (words / (2.2 * u.rate)) * 1000 + 4000);
  u.onend = () => finish('ended');
  u.onerror = (e) => finish(e.error === 'interrupted' || e.error === 'canceled' ? 'cancelled' : 'error');
  synth.speak(u);
  return { done, cancel() { finish('cancelled'); synth.cancel(); } };
}
