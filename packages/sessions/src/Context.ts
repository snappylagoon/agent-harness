
import type { AiMessage, OPERATIONS, OperationOptions } from "@agent-harness/core";
import { messageInputTokens } from "@agent-harness/core/PromptTokens";
import type { TurnMessages } from "./Hydrate";
import { HistoryStrategy } from "./records/Settings";

export type HistoryOptions = OperationOptions<typeof OPERATIONS["compaction.context"]["id"]>;

export function estimatedTokens(message: AiMessage): number {
  return messageInputTokens(message);
}

export const WINDOW_STEP_TURNS = 4;

export function fittedTurns(turns: readonly TurnMessages[], history: HistoryOptions): TurnMessages[] {
  let kept = [...turns];
  if (history.strategy === HistoryStrategy.Window && history.window_tokens !== undefined) {
    // Older turns cannot enter the window once the newest suffix fills it.
    let room = history.window_tokens;
    let first = kept.length;
    while (first > 0) {
      const [, group] = kept[first - 1]!;
      for (const message of group) {
        room -= estimatedTokens(message);
        if (room < 0) break;
      }
      if (room < 0) break;
      first--;
    }
    const stepped = Math.ceil(first / WINDOW_STEP_TURNS) * WINDOW_STEP_TURNS;
    kept = kept.slice(Math.min(stepped, kept.length - 1));
  }
  return kept;
}

export function fitHistory(turns: readonly TurnMessages[], history: HistoryOptions): AiMessage[] {
  return fittedTurns(turns, history).flatMap(([, group]) => [...group]);
}
