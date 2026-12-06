/**
 * macOS on-device speech recognition through the Tauri bridge (src-tauri/swift/Speech.swift).
 * Runs on the finished recording, never during the exam itself, and never sends audio off the Mac.
 * Outside the desktop app every call reports `unavailable` so the web build keeps working.
 */
import { blobToWav16k } from './wav';

export type AsrAuth = 'authorized' | 'denied' | 'restricted' | 'notDetermined' | 'unknown';
export interface AsrStatus {
  available: boolean;
  authorization: AsrAuth;
  /** On-device model installed and usable. */
  onDevice: boolean;
  /** 'speech-analyzer' (macOS 26+, model downloadable in-app) or 'sf-speech' (macOS 12–15). */
  engine?: 'speech-analyzer' | 'sf-speech';
  model?: 'installed' | 'downloading' | 'notInstalled' | 'unsupported';
  reason?: string;
  error?: string;
}
export interface AsrSegment { w: string; conf: number; t: number; d: number }
export type AsrResult =
  | { ok: true; text: string; segments: AsrSegment[]; noSpeech: boolean }
  | { ok: false; error: string; detail?: string };

export const ASR_LOCALE = 'en-US';

export function isDesktop(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function invoke<T>(cmd: string, args?: unknown, headers?: Record<string, string>): Promise<T> {
  const { invoke: inv } = await import('@tauri-apps/api/core');
  return inv<T>(cmd, args as never, headers ? { headers } : undefined);
}

export async function asrStatus(): Promise<AsrStatus> {
  if (!isDesktop()) return { available: false, authorization: 'unknown', onDevice: false, reason: 'not_desktop' };
  try { return await invoke<AsrStatus>('speech_status', { locale: ASR_LOCALE }); }
  catch (e) { return { available: false, authorization: 'unknown', onDevice: false, reason: String(e) }; }
}

/**
 * Make recognition usable: on macOS 26+ downloads the English on-device model (may take a minute);
 * on older macOS shows the Speech permission prompt.
 */
export async function prepareAsr(): Promise<AsrStatus> {
  if (!isDesktop()) return { available: false, authorization: 'unknown', onDevice: false, reason: 'not_desktop' };
  try { return await invoke<AsrStatus>('speech_prepare', { locale: ASR_LOCALE }); }
  catch (e) { return { available: false, authorization: 'unknown', onDevice: false, error: 'bridge_error', reason: String(e) }; }
}

/** Usable for scoring only when authorized and the on-device model exists (no server fallback). */
export function asrUsable(s: AsrStatus): boolean {
  return s.available && s.onDevice && s.authorization === 'authorized';
}

export async function transcribeBlob(blob: Blob): Promise<AsrResult> {
  if (!isDesktop()) return { ok: false, error: 'not_desktop' };
  try {
    const wav = await blobToWav16k(blob);
    const r = await invoke<{ text?: string; segments?: AsrSegment[]; noSpeech?: boolean; error?: string; detail?: string }>(
      'speech_transcribe', wav, { 'x-locale': ASR_LOCALE },
    );
    if (r.error) return { ok: false, error: r.error, detail: r.detail };
    return { ok: true, text: r.text ?? '', segments: r.segments ?? [], noSpeech: !!r.noSpeech };
  } catch (e) {
    return { ok: false, error: 'bridge_error', detail: String(e) };
  }
}

export const ASR_ERROR_ZH: Record<string, string> = {
  not_authorized: '未授权语音识别',
  on_device_unavailable: '本机未安装英语离线识别模型',
  recognizer_unavailable: '语音识别暂时不可用',
  locale_unsupported: '系统不支持英语识别',
  recognition_failed: '识别失败',
  timeout: '识别超时',
  missing_usage_description: '应用缺少语音识别权限声明',
  bridge_error: '桌面桥接调用失败',
  model_download_failed: '离线识别模型下载失败',
  not_desktop: '仅桌面版支持系统语音识别',
};
