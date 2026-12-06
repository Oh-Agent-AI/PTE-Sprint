/**
 * Virtual-device hooks for CI acceptance (M2 §13: "CI 用固定题/时间和虚拟设备").
 * Active only when a test harness defines `window.__PTE_TEST_HOOKS__` before the app loads (Playwright addInitScript).
 * Never set by the product. Sessions created while hooks are active are flagged `synthetic`; the Evidence Policy
 * excludes them (DEBUG) unless the harness also opts into `acceptSynthetic` to exercise the full retest projection.
 */
export interface TestHooks {
  /** Simulated stimulus outcome per call: 'ended' (default), 'error', 'watchdog'. Duration in ms. */
  stimulus?: (questionId: string) => { result: 'ended' | 'error' | 'watchdog'; ms?: number };
  /** Simulated recognizer transcript for an attempt (the "learner speech" of a virtual device). */
  transcript?: (questionId: string) => string | null;
  /** Let synthetic sessions count as strict evidence (acceptance runs only). */
  acceptSynthetic?: boolean;
}

export function testHooks(): TestHooks | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { __PTE_TEST_HOOKS__?: TestHooks }).__PTE_TEST_HOOKS__ ?? null;
}
