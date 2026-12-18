import type { MethodResult } from "@agent-harness/client-sdk";

import { formatUsd, perMillion } from "../../lib/Format";

// Prices and costs. The prices of a model are per token in USD as decimal strings; they are shown per million tokens. Costs of turns arrive
// as strings (or null when a turn could not be priced) and are only added up here to check the screen, never to replace the host total.

export type Offering = MethodResult<"models.list">["items"][number];
export type Pricing = NonNullable<Offering["pricing"]>;

const ROWS: readonly (readonly [keyof Pricing, string])[] = [
  ["prompt", "Input"],
  ["completion", "Output"],
  ["inputCacheRead", "Cached input read"],
  ["inputCacheWrite", "Cached input write"],
  ["internalReasoning", "Reasoning"],
];

/** The price lines of a model, per million tokens: only those it has. */
export function priceRows(pricing: Pricing | null | undefined): { label: string; perMillion: string }[] {
  if (pricing === null || pricing === undefined) {
    return [];
  }
  return ROWS.flatMap(([key, label]) => {
    const price = pricing[key];
    const value = typeof price === "string" ? perMillion(price) : null;
    return value === null ? [] : [{ label, perMillion: value }];
  });
}

/** What a call of this size would cost at the price of the model, or null when it has no input or output price. */
export function estimate(pricing: Pricing | null | undefined, inputTokens: number, outputTokens: number): string | null {
  if (pricing?.prompt === undefined || pricing.completion === undefined) {
    return null;
  }
  const cost = Number(pricing.prompt) * inputTokens + Number(pricing.completion) * outputTokens;
  const discounted = pricing.discount === null || pricing.discount === undefined ? cost : cost * (1 - pricing.discount);
  return Number.isFinite(discounted) ? String(Number(discounted.toFixed(6))) : null;
}

/** The sum of costs where some may be null: null only when none is priced, and how many were not. */
export function sumCosts(costs: readonly (string | null)[]): { total: string | null; unpriced: number } {
  const priced = costs.filter((cost): cost is string => cost !== null);
  return { total: priced.length === 0 ? null : String(Number(priced.reduce((sum, cost) => sum + Number(cost), 0).toFixed(6))), unpriced: costs.length - priced.length };
}

export const GROUPS = ["none", "owner", "agent", "type", "trigger", "source", "harness", "label"] as const;
export type Group = (typeof GROUPS)[number];
export const GROUP_LABEL: Readonly<Record<Group, string>> = { none: "All", owner: "By owner", agent: "By agent", type: "By session type", trigger: "By trigger", source: "By source", harness: "By harness", label: "By label" };

/** The capabilities of an offering as badge texts: a true flag by its name, a text or number as `name: value`; false and empty ones are left out. */
export function capabilityBadges(capabilities: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(capabilities).flatMap(([name, value]) => (value === true ? [name] : typeof value === "string" && value !== "" ? [`${name}: ${value}`] : typeof value === "number" ? [`${name}: ${value}`] : []));
}

export type ChartRow = { readonly group: string; readonly costUsd: number; readonly inputTokens: number; readonly outputTokens: number };

/** The rows of a usage report as chart data: one entry per group, cost as a number (unpriced is 0), tokens as they are. */
export function chartRows(rows: readonly { key: string | null; costUsd: string | null; inputTokens: number; outputTokens: number }[]): ChartRow[] {
  return rows.map((row) => ({ group: row.key ?? "all sessions", costUsd: row.costUsd === null ? 0 : Number(row.costUsd), inputTokens: row.inputTokens, outputTokens: row.outputTokens }));
}

/** A cost the way the screens say it: the priced total, with how many turns it leaves out; all unpriced is "not priced", never "$0". */
export function costText(costUsd: string | null, unpricedTurns: number, turns: number): string {
  if (turns > 0 && unpricedTurns >= turns) {
    return "not priced";
  }
  return unpricedTurns > 0 ? `${formatUsd(costUsd)} + ${unpricedTurns} not priced` : formatUsd(costUsd);
}

/** TOKENS USED: what `sessions.usage` says, in one phrase: input plus output of every call, over the turns, and what it cost. */
export function usedText(usage: { readonly turns: number; readonly tokens: number; readonly costUsd: string | null; readonly unpricedTurns: number }): string {
  return `${usage.tokens} tokens over ${usage.turns} turns, ${costText(usage.costUsd, usage.unpricedTurns, usage.turns)}`;
}
