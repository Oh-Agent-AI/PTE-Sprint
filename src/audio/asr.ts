import { testHooks } from '../testing/hooks';
/**
 * Optional live transcription via the Web Speech API. Availability varies by
 * platform (often missing in desktop WebViews); results are treated as medium
 * confidence and the UI falls back to learner self-check when unavailable.
 */
type SR = { start(): void; stop(): void; abort(): void; continuous: boolean; interimResults: boolean; lang: string;
  onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }> & { isFinal: boolean }> }) => void) | null;
  onerror: ((e: unknown) => void) | null; onend: (() => void) | null };

export function asrAvailable(): boolean {
  if (testHooks()?.transcript) return true;
  const w = window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown };
  return !!(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export interface LiveTranscriber { stop(): Promise<string> }


/** `testQuestionId` is used only by the CI virtual device hook; it is never passed to a real recognizer. */
export function startTranscriber(testQuestionId?: string): LiveTranscriber | null {
  const hooks = testHooks();
  if (hooks?.transcript && testQuestionId) {
    const t = hooks.transcript(testQuestionId);
    return { stop: async () => (t ?? '').trim() };
  }
  const w = window as unknown as { SpeechRecognition?: new () => SR; webkitSpeechRecognition?: new () => SR };
  const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
  if (!Ctor) return null;
  try {
    const r = new Ctor();
    r.continuous = true;
    r.interimResults = true;
    r.lang = 'en-US';
    let text = '';
    let finished!: () => void;
    const ended = new Promise<void>((res) => { finished = res; });
    r.onresult = (e) => {
      text = Array.from(e.results).map((x) => x[0].transcript).join(' ');
    };
    r.onerror = () => finished();
    r.onend = () => finished();
    r.start();
    return {
      async stop() {
        try { r.stop(); } catch { /* ignore */ }
        await Promise.race([ended, new Promise((res) => setTimeout(res, 1500))]);
        return text.trim();
      },
    };
  } catch {
    return null;
  }
}
