
import type { AiMessage, OPERATIONS, OperationOptions } from "@agent-harness/core";
import { roughMessageTokens } from "@agent-harness/core/Tokens";
import type { TurnMessages } from "./Hydrate";
import { HistoryStrategy } from "./records/Settings";

export type HistoryOptions = OperationOptions<typeof OPERATIONS["compaction.context"]["id"]>;

export function estimatedTokens(message: AiMessage): number {
  return roughMessageTokens(message);
}

export const WINDOW_STEP_TURNS = 4;

export function fittedTurns(turns: readonly TurnMessages[], history: HistoryOptions): TurnMessages[] {
  let kept = [...turns];
  if (history.strategy === HistoryStrategy.Window && history.window_tokens !== undefined) {
    const sizes = kept.map(([, group]) => group.reduce((sum, message) => sum + estimatedTokens(message), 0));
    let total = sizes.reduce((sum, size) => sum + size, 0);
    let first = 0;
    while (total > history.window_tokens && first < kept.length - 1) {
      total -= sizes[first] ?? 0;
      first += 1;
    }
    const stepped = Math.ceil(first / WINDOW_STEP_TURNS) * WINDOW_STEP_TURNS;
    kept = kept.slice(Math.min(stepped, kept.length - 1));
  }
  return kept;
}

export function fitHistory(turns: readonly TurnMessages[], history: HistoryOptions): AiMessage[] {
  return fittedTurns(turns, history).flatMap(([, group]) => [...group]);
}
