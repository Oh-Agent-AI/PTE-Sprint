/** Deterministic, dependency-free content fingerprint (FNV-1a 32-bit, hex). Not a security hash. */
export function fnv1a(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

/** Normalised text fingerprint: case, punctuation and spacing changes do not change it. */
export function textFingerprint(text: string): string {
  return fnv1a(normTokens(text).join(' '));
}

export function normTokens(text: string): string[] {
  return text.toLowerCase().replace(/[’']/g, "'").replace(/[^a-z0-9' ]+/g, ' ').split(/\s+/).filter(Boolean);
}

/** Token-set Jaccard similarity, used to catch near-duplicate items across pools. */
export function jaccard(a: string, b: string): number {
  const A = new Set(normTokens(a)), B = new Set(normTokens(b));
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  return inter / Math.max(1, A.size + B.size - inter);
}

/** Stable JSON for hashing candidate objects (sorted keys). */
export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).filter((k) => o[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(',')}}`;
}
