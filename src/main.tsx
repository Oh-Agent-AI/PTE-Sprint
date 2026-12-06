import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './ui/App';
import './ui/styles.css';
import { testHooks } from './testing/hooks';
import { setAcceptSynthetic } from './evidence/policy';

// CI acceptance harness only (window.__PTE_TEST_HOOKS__ set by Playwright before load).
if (testHooks()?.acceptSynthetic) setAcceptSynthetic(true);

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);

// Desktop ASR self-test (no-op unless launched with PTE_ASR_SELFTEST).
if ('__TAURI_INTERNALS__' in window) {
  void (async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    const input = await invoke<[number[], string] | null>('asr_selftest_input');
    if (!input) return;
    const { runAsrSelfTest } = await import('./audio/asrSelfTest');
    const report = await runAsrSelfTest(Uint8Array.from(input[0]), input[1]).catch((e) => ({ error: String(e) }));
    await invoke('asr_selftest_report', { report });
  })();
}
