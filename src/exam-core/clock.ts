/**
 * Exam clock. Deadlines are stored as absolute epoch milliseconds so they survive
 * reloads/crashes; within one page lifetime `now()` advances monotonically
 * (anchored to performance.now), so wall-clock adjustments cannot move it backwards.
 */
export interface Clock {
  now(): number;
}

export function createMonotonicClock(): Clock {
  const epochAnchor = Date.now();
  const perfAnchor = performance.now();
  let last = epochAnchor;
  return {
    now() {
      const t = epochAnchor + (performance.now() - perfAnchor);
      last = Math.max(last, t);
      return last;
    },
  };
}

export function createManualClock(start = 1_700_000_000_000): Clock & { advance(ms: number): void; set(t: number): void } {
  let t = start;
  return {
    now: () => t,
    advance(ms) { t += ms; },
    set(v) { t = v; },
  };
}
