import { formatCacheHit, formatTokens, formatUsd } from "../../lib/Format";

// The cells of one model call in the message options: a title and four aligned figures (the request's context, tokens in, tokens out, the share
// served from the cache) and the cost. Plain data, so the layout (a grid of equal columns) never depends on the text.

export type CallRowInput = {
  readonly purpose: string;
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
  /** Four cells, always in this order: context, in, out, cached. A cell that has no value is "-". */
  readonly figures: readonly (readonly [label: string, value: string])[];
  readonly cost: string;
};

export function callRowCells(call: CallRowInput): CallRowCells {
  return {
    title: `${call.purpose} ${call.step}`,
    figures: [
      ["context", call.context === null ? "-" : `${call.context.reported ? "" : "~"}${formatTokens(call.context.requestTokens)}`],
      ["in", formatTokens(call.inputTokens)],
      ["out", formatTokens(call.outputTokens)],
      ["cached", formatCacheHit(call) ?? "-"],
    ],
    cost: call.priced ? formatUsd(call.costUsd) : "unpriced",
  };
}
