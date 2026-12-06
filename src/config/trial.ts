/**
 * Trial parameters (M2 §09/§14). Every number here is an uncalibrated design hypothesis ("待校准"), not a fact.
 * Override per device via kv `trial-config` (Profile → 调试 → 试验参数) — plans freeze a copy when created, so
 * changing these never rewrites an active or past plan.
 */
export interface RsProtocolConfig {
  itemType: 'RS';
  metricId: 'rs.ordered_match';
  band: string;
  /** Valid first-seen strict samples per group (baseline / retest). */
  groupSize: number;
  /** Per-item threshold for "达标" (ordered match ratio). */
  itemThreshold: number;
  /** In the latest group, at least this many items must reach the threshold. */
  minItemsAtThreshold: number;
  /** Median improvement vs baseline, in ratio points (0.10 = 10 percentage points). */
  minMedianDelta: number;
  /** Max supplementary items per group when samples are invalid (frozen in the plan). */
  supplementLimit: number;
}

export interface TrialConfig {
  version: string;
  rs: RsProtocolConfig;
  /** Sprint length default (days). */
  sprintDays: number;
  /** Lesson / study-kit time targets (minutes). */
  lessonMinutes: number;
  miniDiagnosticMinutes: number;
  /** Coach candidate expiry (ms). */
  candidateTtlMs: number;
}

export const DEFAULT_TRIAL: TrialConfig = {
  version: 'trial-2026.12-a',
  rs: { itemType: 'RS', metricId: 'rs.ordered_match', band: 'rs-12-16', groupSize: 3, itemThreshold: 0.8, minItemsAtThreshold: 2, minMedianDelta: 0.1, supplementLimit: 2 },
  sprintDays: 7,
  lessonMinutes: 20,
  miniDiagnosticMinutes: 5,
  candidateTtlMs: 24 * 3600_000,
};

let override: Partial<TrialConfig> | null = null;
export function setTrialOverride(o: Partial<TrialConfig> | null) { override = o; }
export function trialConfig(): TrialConfig {
  if (!override) return DEFAULT_TRIAL;
  return { ...DEFAULT_TRIAL, ...override, rs: { ...DEFAULT_TRIAL.rs, ...(override.rs ?? {}) }, version: override.version ?? `${DEFAULT_TRIAL.version}+override` };
}
