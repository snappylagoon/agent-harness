import type { MethodResult } from "@agent-harness/client-sdk";

import { formatUsd, perMillion } from "../../lib/Format";


export type Offering = MethodResult<"models.list">["items"][number];
export type Pricing = NonNullable<Offering["pricing"]>;

const ROWS: readonly (readonly [keyof Pricing, string])[] = [
  ["prompt", "Input"],
  ["completion", "Output"],
  ["inputCacheRead", "Cached input read"],
  ["inputCacheWrite", "Cached input write"],
  ["internalReasoning", "Reasoning"],
];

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

export function estimate(pricing: Pricing | null | undefined, inputTokens: number, outputTokens: number): string | null {
  if (pricing?.prompt === undefined || pricing.completion === undefined) {
    return null;
  }
  const cost = Number(pricing.prompt) * inputTokens + Number(pricing.completion) * outputTokens;
  const discounted = pricing.discount === null || pricing.discount === undefined ? cost : cost * (1 - pricing.discount);
  return Number.isFinite(discounted) ? String(Number(discounted.toFixed(6))) : null;
}

export function sumCosts(costs: readonly (string | null)[]): { total: string | null; unpriced: number } {
  const priced = costs.filter((cost): cost is string => cost !== null);
  return { total: priced.length === 0 ? null : String(Number(priced.reduce((sum, cost) => sum + Number(cost), 0).toFixed(6))), unpriced: costs.length - priced.length };
}

export const GROUPS = ["none", "owner", "agent", "type", "trigger", "source", "harness", "label"] as const;
export type Group = (typeof GROUPS)[number];
export const GROUP_LABEL: Readonly<Record<Group, string>> = { none: "All", owner: "By owner", agent: "By agent", type: "By session type", trigger: "By trigger", source: "By source", harness: "By harness", label: "By label" };

export function capabilityBadges(capabilities: Readonly<Record<string, unknown>>): string[] {
  return Object.entries(capabilities).flatMap(([name, value]) => (value === true ? [name] : typeof value === "string" && value !== "" ? [`${name}: ${value}`] : typeof value === "number" ? [`${name}: ${value}`] : []));
}

export type ChartRow = { readonly group: string; readonly costUsd: number; readonly inputTokens: number; readonly outputTokens: number };

export function chartRows(rows: readonly { key: string | null; costUsd: string | null; inputTokens: number; outputTokens: number }[]): ChartRow[] {
  return rows.map((row) => ({ group: row.key ?? "all sessions", costUsd: row.costUsd === null ? 0 : Number(row.costUsd), inputTokens: row.inputTokens, outputTokens: row.outputTokens }));
}

export function costText(costUsd: string | null, unpricedTurns: number, turns: number): string {
  if (turns > 0 && unpricedTurns >= turns) {
    return "not priced";
  }
  return unpricedTurns > 0 ? `${formatUsd(costUsd)} + ${unpricedTurns} not priced` : formatUsd(costUsd);
}

export function usedText(usage: { readonly turns: number; readonly tokens: number; readonly costUsd: string | null; readonly unpricedTurns: number }): string {
  return `${usage.tokens} tokens over ${usage.turns} turns, ${costText(usage.costUsd, usage.unpricedTurns, usage.turns)}`;
}
