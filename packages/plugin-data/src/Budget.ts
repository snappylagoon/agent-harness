import { AiErrorCode } from "@agent-harness/core";
import { SessionConflict } from "@agent-harness/sessions/services";

/** The ceilings of one collection. A missing ceiling is no ceiling. */
export type BudgetLimits = { readonly maxRows?: number; readonly maxBytes?: number };

export type BudgetUsage = { readonly rows: number; readonly bytes: number };

/** Why a write was refused: the ceiling, what is used (or would be), and when a rate refusal may be retried. */
export type BudgetRefusal = {
  readonly what: "rows" | "bytes" | "rate";
  readonly limit: number;
  readonly used: number;
  readonly retryAfterSeconds?: number;
};

/** The limits of a collection: the manifest's, else the default ceilings of the plugin options. */
export function effectiveLimits(
  manifest: { readonly max_rows?: number | undefined; readonly max_bytes?: number | undefined } | undefined,
  defaults: BudgetLimits,
): BudgetLimits {
  const maxRows = manifest?.max_rows ?? defaults.maxRows;
  const maxBytes = manifest?.max_bytes ?? defaults.maxBytes;
  return { ...(maxRows === undefined ? {} : { maxRows }), ...(maxBytes === undefined ? {} : { maxBytes }) };
}

/** Pure check before an insert of `addRows` rows and `addBytes` bytes. Null: allowed. */
export function checkSize(limits: BudgetLimits, usage: BudgetUsage, addRows: number, addBytes: number): BudgetRefusal | null {
  if (limits.maxRows !== undefined && usage.rows + addRows > limits.maxRows) {
    return { what: "rows", limit: limits.maxRows, used: usage.rows };
  }
  if (limits.maxBytes !== undefined && usage.bytes + addBytes > limits.maxBytes) {
    return { what: "bytes", limit: limits.maxBytes, used: usage.bytes };
  }
  return null;
}

/** The size of a record as the budget counts it: the length of its JSON text. */
export const recordBytes = (data: Record<string, unknown>): number => JSON.stringify(data).length;

const WINDOW_MS = 60_000;

/** A per-plugin sliding window of writes in the last minute. In memory; the time comes from `now` (the kernel clock). */
export class WriteRate {
  private readonly stamps = new Map<string, number[]>();

  constructor(
    private readonly now: () => Date,
    private readonly perMinute: number | undefined,
  ) {}

  /** Takes `count` writes for `plugin`: null when allowed (they count from now), else the refusal. */
  take(plugin: string, count = 1): BudgetRefusal | null {
    if (this.perMinute === undefined) {
      return null;
    }
    const at = this.now().getTime();
    const live = (this.stamps.get(plugin) ?? []).filter((stamp) => stamp > at - WINDOW_MS);
    if (live.length + count > this.perMinute) {
      this.stamps.set(plugin, live);
      const oldest = live[0] ?? at;
      return { what: "rate", limit: this.perMinute, used: live.length, retryAfterSeconds: Math.max(1, Math.ceil((oldest + WINDOW_MS - at) / 1000)) };
    }
    for (let i = 0; i < count; i += 1) {
      live.push(at);
    }
    this.stamps.set(plugin, live);
    return null;
  }
}

/** The coded error of a refusal (`AiErrorCode.PluginDataQuota`, details `{ what, limit, used, retryAfterSeconds? }`). */
export function quotaError(plugin: string, collection: string, refusal: BudgetRefusal): SessionConflict {
  return new SessionConflict(AiErrorCode.PluginDataQuota, `${plugin}/${collection}: the ${refusal.what} limit of ${refusal.limit} is reached`, { ...refusal });
}
