import { AiErrorCode } from "@agent-harness/plugin-sdk";
import type { SessionConflict } from "@agent-harness/plugin-sdk";
import { dataBindings } from "./HostBindings";

export type BudgetLimits = { readonly maxRows?: number; readonly maxBytes?: number };

export type BudgetUsage = { readonly rows: number; readonly bytes: number };

export type BudgetRefusal = {
  readonly what: "rows" | "bytes" | "rate";
  readonly limit: number;
  readonly used: number;
  readonly retryAfterSeconds?: number;
};

export function effectiveLimits(
  manifest: { readonly max_rows?: number | undefined; readonly max_bytes?: number | undefined } | undefined,
  defaults: BudgetLimits,
): BudgetLimits {
  const maxRows = manifest?.max_rows ?? defaults.maxRows;
  const maxBytes = manifest?.max_bytes ?? defaults.maxBytes;
  return { ...(maxRows === undefined ? {} : { maxRows }), ...(maxBytes === undefined ? {} : { maxBytes }) };
}

export function checkSize(limits: BudgetLimits, usage: BudgetUsage, addRows: number, addBytes: number): BudgetRefusal | null {
  if (limits.maxRows !== undefined && usage.rows + addRows > limits.maxRows) {
    return { what: "rows", limit: limits.maxRows, used: usage.rows };
  }
  if (limits.maxBytes !== undefined && usage.bytes + addBytes > limits.maxBytes) {
    return { what: "bytes", limit: limits.maxBytes, used: usage.bytes };
  }
  return null;
}

export const recordBytes = (data: Record<string, unknown>): number => JSON.stringify(data).length;

const WINDOW_MS = 60_000;

export class WriteRate {
  private readonly stamps = new Map<string, number[]>();

  constructor(
    private readonly now: () => Date,
    private readonly perMinute: number | undefined,
  ) {}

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

export function quotaError(plugin: string, collection: string, refusal: BudgetRefusal): SessionConflict {
  return new (dataBindings().SessionConflict)(AiErrorCode.PluginDataQuota, `${plugin}/${collection}: the ${refusal.what} limit of ${refusal.limit} is reached`, { ...refusal });
}
