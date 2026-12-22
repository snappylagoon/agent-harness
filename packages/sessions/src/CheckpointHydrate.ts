import type { AiCheckpoint } from "@agent-harness/agent/records/Checkpoint";
import type { TurnMessages } from "./Hydrate";
import type { SessionSummary } from "./records/Summary";

/**
 * The stored checkpoints as the context sees them (`availableSummaries`), newest revision first. A checkpoint
 * is listed only when every turn it covers is in `history`. Listing one hides nothing: only an AiContextCompacted
 * record that names it changes what the model sees.
 */
export function availableCheckpoints(summaries: readonly SessionSummary[], history: readonly TurnMessages[]): AiCheckpoint[] {
  const idsByTurn = new Map<string, string[]>();
  for (const [turn, group] of history) {
    idsByTurn.set(turn.id, group.flatMap((message) => (message.id === null || message.id === undefined ? [] : [message.id])));
  }
  return summaries
    .filter((one) => one.coveredTurnIds.length > 0 && one.coveredTurnIds.every((id) => idsByTurn.has(id)))
    .map((one) => ({
      id: one.id,
      content: one.content,
      coveredTurnIds: one.coveredTurnIds,
      coveredMessageIds: one.coveredTurnIds.flatMap((id) => idsByTurn.get(id) ?? []),
      throughTurnId: one.throughTurnId,
      revision: one.revision,
      kept: [],
      skills: one.skills,
      tokenCount: one.tokenCount,
    }))
    .sort((a, b) => b.revision - a.revision);
}
