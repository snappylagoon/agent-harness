import { UsageCallKind, UsagePart, UsageCategory } from "@agent-harness/protocol/UsageCategory";

import { formatCacheHit, formatTokens, formatUsd } from "../../lib/Format";


export type CallRowInput = {
  readonly purpose: string;
  readonly category?: UsageCategory;
  readonly part?: UsagePart | null;
  readonly step: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly costUsd: string | number | null;
  readonly priced: boolean;
  readonly context: { readonly reported: boolean; readonly requestTokens: number } | null;
};

export type CallRowCells = {
  readonly title: string;
  readonly figures: readonly (readonly [label: string, value: string])[];
  readonly cost: string;
};

export function callRowCells(call: CallRowInput): CallRowCells {
  return {
    title: `${call.category === undefined ? "" : `${sourceLabel(call.category, call.part ?? null)} · `}${call.purpose} ${call.step}`,
    figures: [
      ["context", call.context === null ? "-" : `${call.context.reported ? "" : "~"}${formatTokens(call.context.requestTokens)}`],
      ["in", formatTokens(call.inputTokens)],
      ["out", formatTokens(call.outputTokens)],
      ["cached", formatCacheHit(call) ?? "-"],
    ],
    cost: call.priced ? formatUsd(call.costUsd) : "unpriced",
  };
}

export const CATEGORY_LABEL: Readonly<Record<UsageCategory, string>> = {
  [UsageCategory.Model]: "Turn model calls",
  [UsageCategory.Context]: "Context preparation",
  [UsageCategory.Compaction]: "Compaction",
  [UsageCategory.TurnSummary]: "Turn summary",
  [UsageCategory.Memory]: "Memory",
  [UsageCategory.Embeddings]: "Embeddings",
  [UsageCategory.Other]: "Other",
};

export const PART_LABEL: Readonly<Record<UsagePart, string>> = {
  [UsagePart.MemoryRecall]: "Memory recall",
  [UsagePart.ToolSelection]: "Skill and tool selection",
  [UsagePart.Messages]: "Messages (first/last)",
  [UsagePart.Summaries]: "Summaries",
  [UsagePart.Memories]: "Memories",
  [UsagePart.Queries]: "Search queries",
  [UsagePart.Other]: "Other",
};

export const KIND_LABEL: Readonly<Record<UsageCallKind, string>> = {
  [UsageCallKind.Chat]: "Chat",
  [UsageCallKind.Embedding]: "Embedding",
  [UsageCallKind.Rerank]: "Rerank",
  [UsageCallKind.Decision]: "Decision",
  [UsageCallKind.Extraction]: "Extraction",
};

export function sourceLabel(category: UsageCategory, part: UsagePart | null): string {
  return part === null ? CATEGORY_LABEL[category] : `${CATEGORY_LABEL[category]}: ${PART_LABEL[part]}`;
}

export type CostLineInput = {
  readonly calls: number;
  readonly unpricedCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly costUsd: string | number;
};

export type CostBreakdownInput = {
  readonly totalCostUsd?: string | number | undefined;
  readonly unpricedCalls?: number | undefined;
  readonly breakdown?: readonly (CostLineInput & { readonly category: UsageCategory; readonly parts: readonly (CostLineInput & { readonly part: UsagePart })[] })[] | undefined;
};

export type CostRow = { readonly key: string; readonly label: string; readonly part: boolean; readonly cost: string; readonly detail: string };

const notPriced = (count: number): string => (count === 0 ? "" : `${count} not priced`);

function costRow(key: string, label: string, part: boolean, line: CostLineInput): CostRow {
  const tokens = line.inputTokens + line.outputTokens + line.cacheReadTokens + line.cacheWriteTokens;
  const detail = [`${formatTokens(tokens)} tokens`, `${line.calls} ${line.calls === 1 ? "call" : "calls"}`, notPriced(line.unpricedCalls)];
  return {
    key,
    label,
    part,
    cost: line.unpricedCalls === line.calls ? "not priced" : formatUsd(line.costUsd),
    detail: detail.filter((text) => text !== "").join(" · "),
  };
}

/** The turn's total cost as one value; null while there is no call to total. */
export function turnTotalText(data: CostBreakdownInput): string | null {
  const lines = data.breakdown ?? [];
  const calls = lines.reduce((total, line) => total + line.calls, 0);
  if (data.totalCostUsd === undefined || calls === 0) return null;
  const unpriced = data.unpricedCalls ?? 0;
  if (unpriced === calls) return "not priced";
  return [formatUsd(data.totalCostUsd), notPriced(unpriced)].filter((text) => text !== "").join(" · ");
}

export function costRows(data: CostBreakdownInput): readonly CostRow[] {
  return (data.breakdown ?? []).flatMap((line) => [
    costRow(line.category, CATEGORY_LABEL[line.category], false, line),
    ...line.parts.map((part) => costRow(`${line.category}.${part.part}`, PART_LABEL[part.part], true, part)),
  ]);
}
