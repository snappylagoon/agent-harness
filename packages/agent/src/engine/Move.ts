/**
 * The move: what a condition reads, the run just after a node and before the next.
 *
 * A condition reads the `AiMove` and nothing else: the context as it is after the node, the node, the step and the time.
 * The read model (`aiMoveAnswer`, `aiMoveToolCalls`, `aiMoveRemaining`, ...) answers what a route usually asks, without
 * digging through messages.
 */

import { AiRole, aiMessageText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import type { AiToolCall } from "../tools/Call";
import type { AiBudgetRemaining } from "../events/Kinds";
import { aiAgentContextCalls } from "../records/Context";
import type { AiAgentContext } from "../records/Context";
import { AiGeneratedExtension, latest } from "../records/Messages";
import type { AiGenerated } from "../records/Messages";
import { budgetRemaining } from "./Budget";
import type { AiNode } from "./Node";
import type { AiGraphStep } from "./Step";

/** What a route's condition reads: the run just after a node, before the next. */
export type AiMove = {
  /** With the node's messages appended. */
  readonly context: AiAgentContext;
  /** The node that just ran. */
  readonly node: AiNode;
  readonly step: AiGraphStep;
  readonly now: Date;
};

// ── the read model: what a condition asks, without digging through messages ──

/** The turn's latest assistant message. */
export function aiMoveAnswer(move: AiMove): AiMessage | null {
  const messages = move.context.turn.messages;
  for (let at = messages.length - 1; at >= 0; at -= 1) {
    const message = messages[at];
    if (message !== undefined && message.role === AiRole.ASSISTANT) {
      return message;
    }
  }
  return null;
}

/** The text of that message; empty when there is none, or it only asks for tools. */
export function aiMoveAnswerText(move: AiMove): string {
  const answer = aiMoveAnswer(move);
  return answer !== null ? aiMessageText(answer) : "";
}

/** The latest batch of calls, as the messages say they stand. */
export function aiMoveToolCalls(move: AiMove): readonly AiToolCall[] {
  return aiAgentContextCalls(move.context);
}

/** The latest model answer's record this turn: its stop reason and usage. */
export function aiMoveLastGeneration(move: AiMove): AiGenerated | null {
  return latest(move.context.turn.messages, AiGeneratedExtension);
}

/** What is left of the turn's steps, tokens and seconds, and of its cost when the budget has a limit. */
export function aiMoveRemaining(move: AiMove): AiBudgetRemaining {
  return budgetRemaining(move.context, move.now);
}

