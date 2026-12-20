
export type RateDecision = { readonly allowed: true } | { readonly allowed: false; readonly retryAfterSeconds: number };

type Bucket = { tokens: number; at: number };

export class RateLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(private readonly now: () => number = () => Date.now()) {}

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

  forget(key: string): void {
    this.buckets.delete(key);
  }
}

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

export function modelAllowed(patterns: readonly string[] | null | undefined, model: string): boolean {
  return patterns === null || patterns === undefined || patterns.some((pattern) => matches(pattern, model));
}
