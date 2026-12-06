/**
 * Debug settings for the web build (and the desktop app when enabled).
 * Enable with `?debug=1` in the URL (persisted) or from 我的 → 调试. Stored in localStorage, per device.
 */
export interface DebugSettings {
  enabled: boolean;
  /** Waiting-phase multiplier for new sessions (1 = real timing). */
  timeScale: number;
  /** Show the floating inspector panel. */
  panel: boolean;
}

const KEY = 'pte-sprint.debug';
const DEFAULTS: DebugSettings = { enabled: false, timeScale: 1, panel: true };

function read(): DebugSettings {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? { ...DEFAULTS, ...JSON.parse(raw) } : { ...DEFAULTS };
  } catch {
    return { ...DEFAULTS };
  }
}

let current = read();
// `npm run web` turns debug on by default the first time (user can switch it off; the choice persists).
try {
  if (typeof __PTE_WEB_DEV__ !== 'undefined' && __PTE_WEB_DEV__ && localStorage.getItem(KEY) == null) {
    current = { ...current, enabled: true };
  }
} catch { /* ignore */ }
const listeners = new Set<() => void>();

// URL switch: ?debug=1 enables, ?debug=0 disables. Strip it afterwards so reloads keep a clean URL.
try {
  const url = new URL(location.href);
  const v = url.searchParams.get('debug');
  if (v != null) {
    current = { ...current, enabled: v !== '0' };
    localStorage.setItem(KEY, JSON.stringify(current));
    url.searchParams.delete('debug');
    history.replaceState(null, '', url.toString());
  }
} catch { /* non-browser */ }

export function getDebug(): DebugSettings { return current; }

export function setDebug(patch: Partial<DebugSettings>) {
  current = { ...current, ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* ignore */ }
  listeners.forEach((l) => l());
}

export function onDebugChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** timeScale to apply to a new session (1 when debug is off). */
export function sessionTimeScale(): number | undefined {
  return current.enabled && current.timeScale < 1 ? current.timeScale : undefined;
}
