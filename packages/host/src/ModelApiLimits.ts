/**
 * The per-token limits of the model API (docs/AUTH.md, "Model API seam"): pure helpers with no I/O.
 *
 * - `RateLimiter`: a token bucket per key (the token id), in memory. A bucket holds `perMinute` calls and refills at
 *   `perMinute / 60` a second; a refusal says after how many seconds a call would pass.
 * - `modelAllowed`: whether a model id matches the token's `allowedModels` (card ids or patterns where `*` is any run of characters).
 */

export type RateDecision = { readonly allowed: true } | { readonly allowed: false; readonly retryAfterSeconds: number };

type Bucket = { tokens: number; at: number };

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  /** `now` returns milliseconds; a test passes its own clock. */
  constructor(private readonly now: () => number = () => Date.now()) {}

  /** Spend one call of `key`'s bucket of `perMinute`. A bucket that was used under another size is refilled by the new rate. */
  take(key: string, perMinute: number): RateDecision {
    const at = this.now();
    const bucket = this.buckets.get(key) ?? { tokens: perMinute, at };
    const refilled = Math.min(perMinute, bucket.tokens + ((at - bucket.at) / 60_000) * perMinute);
    if (refilled < 1) {
      this.buckets.set(key, { tokens: refilled, at });
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(((1 - refilled) * 60) / perMinute)) };
    }
    this.buckets.set(key, { tokens: refilled - 1, at });
    return { allowed: true };
  }

  /** Forget a key (a revoked token). */
  forget(key: string): void {
    this.buckets.delete(key);
  }
}

/** Whether `model` matches `pattern`: an exact id, or a pattern with a wildcard character that stands for any run of characters. No regular expression is built from the pattern. */
function matches(pattern: string, model: string): boolean {
  const parts = pattern.split("*");
  if (parts.length === 1) {
    return pattern === model;
  }
  const first = parts[0]!;
  const last = parts[parts.length - 1]!;
  if (!model.startsWith(first) || model.length < first.length + last.length || !model.endsWith(last)) {
    return false;
  }
  let at = first.length;
  const end = model.length - last.length;
  for (const part of parts.slice(1, -1)) {
    const found = model.indexOf(part, at);
    if (found < 0 || found + part.length > end) {
      return false;
    }
    at = found + part.length;
  }
  return true;
}

/** Whether `model` is named by one of `patterns` (an exact id, or a pattern with a wildcard for any run of characters). Null: every model. */
export function modelAllowed(patterns: readonly string[] | null | undefined, model: string): boolean {
  return patterns === null || patterns === undefined || patterns.some((pattern) => matches(pattern, model));
}
