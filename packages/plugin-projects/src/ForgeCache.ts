import { CounterName, registerCounter } from "@agent-harness/core/Counters";
import type { ProviderId } from "@agent-harness/core";
import { ForgeError, ForgeErrorCode } from "./ForgeAdapter";
import { GitPriority } from "./GitScheduler";
import { cacheKey } from "./ProviderRegistry";

/** Time to live per kind of entry, in milliseconds. */
export const ForgeTtl = {
  detail: 30_000,
  issueList: 60_000,
  issueDetail: 60_000,
  closedOrMerged: 15 * 60_000,
  failure: 5_000,
} as const;

/** The kind segment of a cache key. A PR kind starts with `pr.` so one prefix drops all of them. */
export const KeyKind = {
  PrCurrent: "pr.current",
  PrDetail: "pr.detail",
  IssueList: "issue.list",
  Issue: "issue.item",
  IssueComments: "issue.comments",
} as const;
export type KeyKind = (typeof KeyKind)[keyof typeof KeyKind];

export const FORGE_CACHE_ENTRY_CAP = 512;
export const FORGE_CACHE_BYTE_CAP = 16 * 1024 * 1024;
/** Below this share of the rate limit left, Background and Normal refreshes wait for the reset. */
export const FORGE_RATE_GATE_RATIO = 0.1;
export const FORGE_BREAKER_THRESHOLD = 3;
export const FORGE_BREAKER_MS = 60_000;
const ERROR_ENTRY_BYTES = 256;

/** Key of the repo part: `provider|host|owner/repo`. A prefix with a trailing `|` selects every kind. */
export function forgeKey(provider: ProviderId, host: string, repo: string, kind: KeyKind, id: string): string {
  return `${cacheKey(provider, host, repo)}|${kind}|${id}`;
}

/** Prefix that selects one kind (or one kind family such as `pr.`) of one repo. */
export function forgePrefix(provider: ProviderId, host: string, repo: string, kindPrefix = ""): string {
  return `${cacheKey(provider, host, repo)}|${kindPrefix}`;
}

export interface RateLimitInfo {
  readonly remaining: number;
  readonly limit: number;
  /** When the window resets, in the clock of the cache (epoch milliseconds). */
  readonly resetAt: number;
}

export interface Cached<T> {
  readonly value: T;
  readonly fetchedAt: number;
  readonly stale: boolean;
}

export interface IForgeReadOptions {
  readonly force?: boolean;
  readonly priority: GitPriority;
  readonly ttlMs: number;
  readonly signal?: AbortSignal;
}

export interface IForgeCacheOptions {
  readonly now?: () => number;
  readonly entryCap?: number;
  readonly byteCap?: number;
  readonly publish?: (prefix: string) => void;
}

/** TTL of a value: an unavailable value lives as long as a failure; a merged or closed item lives long. */
export function ttlFor(value: unknown, baseMs: number): number {
  if (typeof value !== "object" || value === null) return baseMs;
  const v = value as { status?: unknown; state?: unknown; pr?: { state?: unknown } };
  if (v.status === "unavailable") return ForgeTtl.failure;
  const state = typeof v.state === "string" ? v.state : typeof v.pr?.state === "string" ? v.pr.state : "";
  const lower = state.toLowerCase();
  return lower === "merged" || lower === "closed" ? ForgeTtl.closedOrMerged : baseMs;
}

interface Entry {
  readonly value?: unknown;
  readonly error?: unknown;
  readonly fetchedAt: number;
  readonly expiresAt: number;
  readonly size: number;
  /** After a failed refresh of a good value, no new refresh starts before this time. */
  retryAt: number;
}

interface Flight {
  readonly gen: number;
  readonly controller: AbortController;
  readonly promise: Promise<{ value: unknown; fetchedAt: number }>;
  waiters: number;
  background: boolean;
}

let totalHits = 0;
let totalMisses = 0;
registerCounter(CounterName.ForgeCacheHits, () => totalHits);
registerCounter(CounterName.ForgeCacheMisses, () => totalMisses);

function sizeOf(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch {
    return ERROR_ENTRY_BYTES;
  }
}

/** The `provider|host` head of a key: the breaker is per host. */
function hostOf(key: string): string {
  const parts = key.split("|");
  return `${parts[0] ?? ""}|${parts[1] ?? ""}`;
}

/**
 * Bounded in-memory cache for forge reads. Stale-while-revalidate, one in-flight call per key, a generation per key so a
 * late older answer never overwrites a newer one, a failure cache, a rate gate and an auth breaker.
 */
export class ForgeCache {
  private readonly entries = new Map<string, Entry>();
  private readonly flights = new Map<string, Flight>();
  private readonly latest = new Map<string, number>();
  private readonly breakers = new Map<string, { failures: number; openUntil: number; error?: ForgeError }>();
  private readonly now: () => number;
  private readonly entryCap: number;
  private readonly byteCap: number;
  private readonly publish: (prefix: string) => void;
  private bytes = 0;
  private gen = 0;
  private gate: RateLimitInfo | undefined;
  private hits = 0;
  private misses = 0;

  constructor(options: IForgeCacheOptions = {}) {
    this.now = options.now ?? Date.now;
    this.entryCap = options.entryCap ?? FORGE_CACHE_ENTRY_CAP;
    this.byteCap = options.byteCap ?? FORGE_CACHE_BYTE_CAP;
    this.publish = options.publish ?? (() => undefined);
  }

  stats(): { hits: number; misses: number; entries: number; bytes: number } {
    return { hits: this.hits, misses: this.misses, entries: this.entries.size, bytes: this.bytes };
  }

  noteRateLimit(info: RateLimitInfo): void {
    this.gate = info;
  }

  /** True while Background and Normal refreshes must wait for the rate limit to reset. */
  gateClosed(): boolean {
    const g = this.gate;
    if (g === undefined) return false;
    if (this.now() >= g.resetAt) {
      this.gate = undefined;
      return false;
    }
    return g.limit > 0 && g.remaining < g.limit * FORGE_RATE_GATE_RATIO;
  }

  breakerOpen(key: string): boolean {
    const b = this.breakers.get(hostOf(key));
    return b !== undefined && this.now() < b.openUntil;
  }

  async read<T>(key: string, fetcher: (signal: AbortSignal) => Promise<T>, opts: IForgeReadOptions): Promise<Cached<T>> {
    const now = this.now();
    const entry = this.entries.get(key);
    const throttled = opts.priority !== GitPriority.Interactive;
    if (entry !== undefined && opts.force !== true) {
      if (entry.error !== undefined) {
        if (now < entry.expiresAt) {
          this.hits++;
          totalHits++;
          this.touch(key, entry);
          throw entry.error;
        }
        this.drop(key);
      } else if (now < entry.expiresAt) {
        this.hits++;
        totalHits++;
        this.touch(key, entry);
        return { value: entry.value as T, fetchedAt: entry.fetchedAt, stale: false };
      } else {
        this.hits++;
        totalHits++;
        this.touch(key, entry);
        if (now >= entry.retryAt && !this.flights.has(key) && !(throttled && (this.gateClosed() || this.breakerOpen(key)))) {
          const flight = this.start(key, fetcher, opts, true);
          flight.promise.catch(() => undefined);
        }
        return { value: entry.value as T, fetchedAt: entry.fetchedAt, stale: true };
      }
    }
    this.misses++;
    totalMisses++;
    if (throttled && opts.force !== true) {
      const breaker = this.breakers.get(hostOf(key));
      if (breaker !== undefined && now < breaker.openUntil && breaker.error !== undefined) throw breaker.error;
      if (this.gateClosed()) throw new ForgeError(ForgeErrorCode.RateLimited, "forge rate limit nearly used up; waiting for the reset");
    }
    const existing = this.flights.get(key);
    const flight = existing !== undefined && opts.force !== true ? existing : this.start(key, fetcher, opts, false);
    const out = await this.wait(flight, opts.signal);
    return { value: out.value as T, fetchedAt: out.fetchedAt, stale: false };
  }

  /** Drops every key that starts with the prefix, then publishes the prefix. */
  invalidate(prefix: string): void {
    for (const key of [...this.entries.keys()]) if (key.startsWith(prefix)) this.drop(key);
    for (const key of [...this.flights.keys()]) {
      if (!key.startsWith(prefix)) continue;
      this.flights.delete(key);
      this.latest.delete(key);
    }
    this.publish(prefix);
  }

  private start(key: string, fetcher: (signal: AbortSignal) => Promise<unknown>, opts: IForgeReadOptions, background: boolean): Flight {
    const gen = ++this.gen;
    const controller = new AbortController();
    this.latest.set(key, gen);
    const run = async (): Promise<{ value: unknown; fetchedAt: number }> => {
      try {
        const value = await fetcher(controller.signal);
        const fetchedAt = this.now();
        if (this.latest.get(key) === gen) this.commit(key, value, fetchedAt, opts.ttlMs);
        this.onSuccess(key);
        return { value, fetchedAt };
      } catch (error) {
        if (this.latest.get(key) === gen && !controller.signal.aborted) this.commitFailure(key, error);
        throw error;
      } finally {
        if (this.flights.get(key) === flight) {
          this.flights.delete(key);
          this.latest.delete(key);
        }
      }
    };
    const flight: Flight = { gen, controller, waiters: 0, background, promise: undefined as never };
    (flight as { promise: Promise<{ value: unknown; fetchedAt: number }> }).promise = run();
    this.flights.set(key, flight);
    return flight;
  }

  private wait(flight: Flight, signal: AbortSignal | undefined): Promise<{ value: unknown; fetchedAt: number }> {
    flight.waiters++;
    flight.background = false;
    if (signal === undefined) return flight.promise.finally(() => void flight.waiters--);
    return new Promise((resolve, reject) => {
      let left = false;
      const leave = (): void => {
        if (left) return;
        left = true;
        signal.removeEventListener("abort", onAbort);
        flight.waiters--;
      };
      const onAbort = (): void => {
        leave();
        if (flight.waiters === 0 && !flight.background) flight.controller.abort(signal.reason);
        reject(signal.reason);
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
      flight.promise.then(
        (v) => {
          leave();
          resolve(v);
        },
        (e: unknown) => {
          leave();
          reject(e);
        },
      );
    });
  }

  private commit(key: string, value: unknown, fetchedAt: number, ttlMs: number): void {
    const ttl = ttlFor(value, ttlMs);
    this.put(key, { value, fetchedAt, expiresAt: fetchedAt + ttl, size: sizeOf(value), retryAt: 0 });
  }

  private commitFailure(key: string, error: unknown): void {
    const at = this.now();
    if (error instanceof ForgeError && error.code === ForgeErrorCode.AuthRequired) this.onAuthFailure(key, error);
    const previous = this.entries.get(key);
    if (previous !== undefined && previous.error === undefined) {
      previous.retryAt = at + ForgeTtl.failure;
      return;
    }
    this.put(key, { error, fetchedAt: at, expiresAt: at + ForgeTtl.failure, size: ERROR_ENTRY_BYTES, retryAt: 0 });
  }

  private onAuthFailure(key: string, error: ForgeError): void {
    const host = hostOf(key);
    const b = this.breakers.get(host) ?? { failures: 0, openUntil: 0 };
    b.failures++;
    if (b.failures >= FORGE_BREAKER_THRESHOLD) {
      b.openUntil = this.now() + FORGE_BREAKER_MS;
      b.error = error;
    }
    this.breakers.set(host, b);
  }

  private onSuccess(key: string): void {
    this.breakers.delete(hostOf(key));
  }

  private put(key: string, entry: Entry): void {
    this.drop(key);
    this.entries.set(key, entry);
    this.bytes += entry.size;
    while ((this.entries.size > this.entryCap || this.bytes > this.byteCap) && this.entries.size > 0) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.drop(oldest);
    }
  }

  private touch(key: string, entry: Entry): void {
    this.entries.delete(key);
    this.entries.set(key, entry);
  }

  private drop(key: string): void {
    const entry = this.entries.get(key);
    if (entry === undefined) return;
    this.entries.delete(key);
    this.bytes -= entry.size;
  }
}
