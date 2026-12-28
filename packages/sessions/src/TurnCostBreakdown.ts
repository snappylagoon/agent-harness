import { EmbeddingPart, UsageCategory, usageSourceOf } from "@agent-harness/core";
import { decimalAdd } from "@agent-harness/agent";
import type { SessionMessageUsage } from "./records/Usage";

export type UsageLine = {
  readonly calls: number;
  readonly unpricedCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  /** The sum of the priced calls; "0" when none has a price. */
  readonly costUsd: string;
};

export type UsagePartLine = UsageLine & { readonly part: EmbeddingPart };

/** `parts` is empty except for embeddings. */
export type UsageCategoryLine = UsageLine & { readonly category: UsageCategory; readonly parts: readonly UsagePartLine[] };

export type TurnCostBreakdown = {
  readonly totalCostUsd: string;
  readonly unpricedCalls: number;
  readonly breakdown: readonly UsageCategoryLine[];
};

function lineOf(rows: readonly SessionMessageUsage[]): UsageLine {
  const sum = (pick: (row: SessionMessageUsage) => number): number => rows.reduce((total, row) => total + pick(row), 0);
  return {
    calls: rows.length,
    unpricedCalls: rows.filter((row) => !row.priced).length,
    inputTokens: sum((row) => row.inputTokens),
    outputTokens: sum((row) => row.outputTokens),
    cacheReadTokens: sum((row) => row.cacheReadTokens),
    cacheWriteTokens: sum((row) => row.cacheWriteTokens),
    costUsd: rows.reduce((total, row) => (row.costUsd === null ? total : decimalAdd(total, row.costUsd)), "0"),
  };
}

/** A turn's rows by category, in the categories' own order; only the categories that made a call. */
export function turnCostBreakdown(rows: readonly SessionMessageUsage[]): TurnCostBreakdown {
  const breakdown: UsageCategoryLine[] = [];
  for (const category of Object.values(UsageCategory)) {
    const members = rows.filter((row) => usageSourceOf(row.purpose).category === category);
    if (members.length === 0) continue;
    const parts = Object.values(EmbeddingPart).flatMap((part) => {
      const own = members.filter((row) => usageSourceOf(row.purpose).part === part);
      return own.length === 0 ? [] : [{ part, ...lineOf(own) }];
    });
    breakdown.push({ category, ...lineOf(members), parts });
  }
  const whole = lineOf(rows);
  return { totalCostUsd: whole.costUsd, unpricedCalls: whole.unpricedCalls, breakdown };
}
