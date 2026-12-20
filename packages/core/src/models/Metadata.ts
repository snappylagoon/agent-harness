import type { IClock } from "../Clock";
import { systemClock } from "../Clock";
import type { AiProvider } from "./Cards";
import { Timestamp } from "@agent-harness/protocol";

export type ModelMetadataLimit = {
  readonly value: number;
  readonly source: {
    readonly url: string;
    readonly field: string;
    readonly providerId: string;
    readonly modelId: string;
    readonly retrievedAt: string;
    readonly scope: "model" | "top_route";
  };
};
export type ModelMetadata = {
  readonly providerId: string;
  readonly modelId: string;
  readonly limits: Readonly<Partial<Record<"contextTokens" | "maxPromptTokens" | "maxOutputTokens", ModelMetadataLimit>>>;
};
export type MetadataRefresh = (provider: AiProvider, signal: AbortSignal) => Promise<readonly ModelMetadata[]>;
export interface ModelMetadataDiscovery { refreshMetadata: MetadataRefresh }

export const MetadataPhase = { Idle: "idle", Refreshing: "refreshing", Ready: "ready", Failed: "failed", Cancelled: "cancelled" } as const;
type Snapshot = { readonly data: readonly ModelMetadata[]; readonly requestId: number; readonly nextAttemptAt: number };
export type MetadataState = Snapshot & (
  | { readonly phase: typeof MetadataPhase.Idle | typeof MetadataPhase.Ready | typeof MetadataPhase.Cancelled | typeof MetadataPhase.Refreshing; readonly error?: never }
  | { readonly phase: typeof MetadataPhase.Failed; readonly error: string }
);
export const MetadataEventKind = { Started: "started", Succeeded: "succeeded", Failed: "failed", Cancelled: "cancelled" } as const;
export type MetadataEvent =
  | { readonly kind: typeof MetadataEventKind.Started; readonly requestId: number }
  | { readonly kind: typeof MetadataEventKind.Succeeded; readonly requestId: number; readonly data: readonly ModelMetadata[]; readonly nextAttemptAt: number }
  | { readonly kind: typeof MetadataEventKind.Failed; readonly requestId: number; readonly error: string; readonly nextAttemptAt: number }
  | { readonly kind: typeof MetadataEventKind.Cancelled; readonly requestId: number; readonly nextAttemptAt: number };

export const INITIAL_METADATA: MetadataState = { phase: MetadataPhase.Idle, requestId: 0, data: [], nextAttemptAt: 0 };

/** idle/ready/failed/cancelled -> started -> success/failure/cancel; stale completions cannot change the snapshot. */
export function reduceMetadata(state: MetadataState, event: MetadataEvent): MetadataState {
  if (event.kind === MetadataEventKind.Started) {
    return event.requestId > state.requestId ? { phase: MetadataPhase.Refreshing, requestId: event.requestId, data: state.data, nextAttemptAt: state.nextAttemptAt } : state;
  }
  if (state.phase !== MetadataPhase.Refreshing || event.requestId !== state.requestId) return state;
  switch (event.kind) {
    case MetadataEventKind.Succeeded: return { phase: MetadataPhase.Ready, requestId: event.requestId, data: event.data, nextAttemptAt: event.nextAttemptAt };
    case MetadataEventKind.Failed: return { phase: MetadataPhase.Failed, requestId: event.requestId, data: state.data, nextAttemptAt: event.nextAttemptAt, error: event.error };
    case MetadataEventKind.Cancelled: return { phase: MetadataPhase.Cancelled, requestId: event.requestId, data: state.data, nextAttemptAt: event.nextAttemptAt };
    default: { const exhaustive: never = event; return exhaustive; }
  }
}

/** Keeps only exact existing identities and the three token quantities with usable source evidence. */
function verified(rows: readonly ModelMetadata[], provider: AiProvider, identities: ReadonlySet<string>): ModelMetadata[] {
  return (Array.isArray(rows) ? rows : []).flatMap(row => {
    if (typeof row !== "object" || row === null || row.providerId !== provider.id || !identities.has(row.modelId) || typeof row.limits !== "object" || row.limits === null) return [];
    const limits: Partial<Record<keyof ModelMetadata["limits"], ModelMetadataLimit>> = {};
    for (const key of ["contextTokens", "maxPromptTokens", "maxOutputTokens"] as const) {
      const limit = row.limits[key];
      if (typeof limit !== "object" || limit === null || !Number.isSafeInteger(limit.value) || limit.value <= 0) continue;
      const source = limit.source;
      if (typeof source !== "object" || source === null || source.providerId !== provider.id || source.modelId !== row.modelId || typeof source.field !== "string" || source.field.trim() === "" ||
        !Timestamp.safeParse(source.retrievedAt).success || !["model", "top_route"].includes(source.scope)) continue;
      try { const url = new URL(source.url); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search) continue; } catch { continue; }
      limits[key] = limit;
    }
    return [{ providerId: provider.id, modelId: row.modelId, limits }];
  });
}

/** Lazy automatic refresh: one request per provider, a 10s deadline, at least five minutes between attempts, no timers while idle. */
export class ModelMetadataCache {
  private readonly states = new Map<string, MetadataState>();
  private readonly pending = new Map<string, Promise<MetadataState>>();
  private readonly controllers = new Map<string, AbortController>();
  constructor(private readonly clock: IClock = systemClock, private readonly ttlSeconds = 3600, private readonly timeoutMs = 10_000) {}

  status(providerId: string): MetadataState { return this.states.get(providerId) ?? INITIAL_METADATA; }

  cancel(providerId: string): void { this.controllers.get(providerId)?.abort(); }

  async read(provider: AiProvider, identities: ReadonlySet<string>, refresh: MetadataRefresh): Promise<MetadataState> {
    const active = this.pending.get(provider.id);
    if (active !== undefined) return active;
    const state = this.status(provider.id);
    const now = this.clock.now().getTime();
    if (state.nextAttemptAt > now) return state;
    const requestId = state.requestId + 1;
    this.states.set(provider.id, reduceMetadata(state, { kind: MetadataEventKind.Started, requestId }));
    const controller = new AbortController();
    this.controllers.set(provider.id, controller);
    const result = Promise.resolve().then(async () => {
      let timeout: ReturnType<typeof setTimeout> | undefined;
      let timedOut = false;
      try {
        const stopped = new Promise<never>((_resolve, reject) => {
          controller.signal.addEventListener("abort", () => reject(new Error(timedOut ? "metadata refresh deadline exceeded" : "metadata refresh cancelled")), { once: true });
          timeout = setTimeout(() => { timedOut = true; controller.abort(); }, Number.isFinite(this.timeoutMs) ? Math.max(1, Math.min(this.timeoutMs, 10_000)) : 10_000);
          if (controller.signal.aborted) reject(new Error("metadata refresh cancelled"));
        });
        const received = await Promise.race([refresh(provider, controller.signal), stopped]);
        if (controller.signal.aborted) throw new Error("metadata refresh cancelled");
        const rows = verified(received, provider, identities);
        const merged = new Map(this.status(provider.id).data.map(row => [row.modelId, row]));
        for (const row of rows) merged.set(row.modelId, { ...row, limits: { ...merged.get(row.modelId)?.limits, ...row.limits } });
        this.apply(provider.id, { kind: MetadataEventKind.Succeeded, requestId, data: [...merged.values()], nextAttemptAt: this.nextAttemptAt() });
      } catch {
        this.apply(provider.id, controller.signal.aborted && !timedOut
          ? { kind: MetadataEventKind.Cancelled, requestId, nextAttemptAt: this.nextAttemptAt() }
          : { kind: MetadataEventKind.Failed, requestId, error: timedOut ? "metadata refresh deadline exceeded" : "provider metadata unavailable", nextAttemptAt: this.nextAttemptAt() });
      } finally {
        clearTimeout(timeout);
        this.controllers.delete(provider.id);
        this.pending.delete(provider.id);
      }
      return this.status(provider.id);
    });
    this.pending.set(provider.id, result);
    return result;
  }

  private nextAttemptAt(): number { return this.clock.now().getTime() + (Number.isFinite(this.ttlSeconds) ? Math.max(300, Math.min(this.ttlSeconds, 86400)) : 3600) * 1000; }
  private apply(providerId: string, event: MetadataEvent): void { this.states.set(providerId, reduceMetadata(this.status(providerId), event)); }
}
