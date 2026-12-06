/**
 * Microphone capture with live level metering and silence auto-stop (PRD TST-04).
 * Produces a Blob plus decoded PCM analysis for deterministic scoring.
 */
import { analyzeSamples, type AudioAnalysis } from '../assessment/score';

export interface RecordingResult {
  blob: Blob | null;
  mime: string;
  durationMs: number;
  endedBy: 'silence' | 'max_time' | 'user' | 'no_audio' | 'device_error';
  analysis: AudioAnalysis | null;
  error?: string;
}

export interface ActiveRecording {
  stop(reason: 'user' | 'max_time'): void;
  done: Promise<RecordingResult>;
  /** Current input level 0..1 (for the UI meter). */
  level(): number;
}

let sharedStream: MediaStream | null = null;

export async function getMicStream(): Promise<MediaStream> {
  if (sharedStream && sharedStream.getAudioTracks().some((t) => t.readyState === 'live')) return sharedStream;
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('当前环境不支持麦克风访问（getUserMedia 不可用）。');
  sharedStream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  return sharedStream;
}

export function releaseMic() {
  sharedStream?.getTracks().forEach((t) => t.stop());
  sharedStream = null;
}

function pickMime(): string {
  const cands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
  for (const c of cands) if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported?.(c)) return c;
  return '';
}

export async function decodeAnalysis(blob: Blob): Promise<AudioAnalysis | null> {
  try {
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
    const data = buf.getChannelData(0);
    const res = analyzeSamples(data, buf.sampleRate);
    void ctx.close();
    return res;
  } catch {
    return null;
  }
}

export async function startRecording(opts: { maxMs: number; silenceStopMs: number; onLevel?: (l: number) => void }): Promise<ActiveRecording> {
  let stream: MediaStream;
  try {
    stream = await getMicStream();
  } catch (e) {
    const err = e instanceof Error ? e.message : String(e);
    return { stop() {}, level: () => 0, done: Promise.resolve({ blob: null, mime: '', durationMs: 0, endedBy: 'device_error', analysis: null, error: err }) };
  }
  const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new Ctx();
  const src = ctx.createMediaStreamSource(stream);
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  src.connect(analyser);
  const buf = new Float32Array(analyser.fftSize);

  const mime = pickMime();
  const rec = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const startedAt = performance.now();
  let lastVoice = 0;
  let spoke = false;
  let current = 0;
  let endedBy: RecordingResult['endedBy'] = 'user';
  let stopped = false;

  const doStop = (reason: RecordingResult['endedBy']) => {
    if (stopped) return;
    stopped = true;
    endedBy = reason;
    clearInterval(meter);
    clearTimeout(maxTimer);
    if (rec.state !== 'inactive') rec.stop();
  };

  const meter = setInterval(() => {
    analyser.getFloatTimeDomainData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
    current = Math.sqrt(sum / buf.length);
    opts.onLevel?.(current);
    const t = performance.now() - startedAt;
    if (current > 0.02) { lastVoice = t; spoke = true; }
    // Before speech starts the learner gets a grace window equal to the silence window + 2s.
    const silentFor = spoke ? t - lastVoice : t;
    const limit = spoke ? opts.silenceStopMs : opts.silenceStopMs + 2000;
    if (silentFor >= limit) doStop('silence');
  }, 50);
  const maxTimer = setTimeout(() => doStop('max_time'), opts.maxMs);

  const done = new Promise<RecordingResult>((resolve) => {
    rec.onstop = async () => {
      void ctx.close();
      const durationMs = performance.now() - startedAt;
      const blob = new Blob(chunks, { type: rec.mimeType || mime || 'audio/webm' });
      const analysis = blob.size ? await decodeAnalysis(blob) : null;
      resolve({ blob: blob.size ? blob : null, mime: blob.type, durationMs, endedBy: endedBy === 'device_error' ? 'device_error' : blob.size ? endedBy : 'no_audio', analysis, error: endedBy === 'device_error' ? '输入设备断开或权限被撤销' : undefined });
    };
    rec.onerror = () => {
      resolve({ blob: null, mime: '', durationMs: performance.now() - startedAt, endedBy: 'device_error', analysis: null, error: 'MediaRecorder error' });
    };
  });

  // Input device unplugged / permission revoked mid-recording: a device error, not a learner stop.
  stream.getAudioTracks().forEach((t) => { t.onended = () => { sharedStream = null; doStop('device_error'); }; });
  rec.start(250);
  return { stop: (r) => doStop(r), done, level: () => current };
}
