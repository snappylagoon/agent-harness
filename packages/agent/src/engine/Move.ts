
import { AiRole, aiMessageText } from "@agent-harness/core/Authoring";
import type { AiMessage } from "@agent-harness/core/Authoring";
import type { AiToolCall } from "../tools/Call";
import type { AiBudgetRemaining } from "../events/Kinds";
import { aiAgentContextCalls } from "../records/Context";
import type { AiAgentContext } from "../records/Context";
import { AiGeneratedExtension, latest } from "../records/Messages";
import type { AiGenerated } from "../records/Messages";
import { budgetRemaining } from "./Budget";
import type { AiNode } from "./Node";
import type { AiGraphStep } from "./Step";

export type AiMove = {
  readonly context: AiAgentContext;
  readonly node: AiNode;
  readonly step: AiGraphStep;
  readonly now: Date;
};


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

export function aiMoveAnswerText(move: AiMove): string {
  const answer = aiMoveAnswer(move);
  return answer !== null ? aiMessageText(answer) : "";
}

export function aiMoveToolCalls(move: AiMove): readonly AiToolCall[] {
  return aiAgentContextCalls(move.context);
}

export function aiMoveLastGeneration(move: AiMove): AiGenerated | null {
  return latest(move.context.turn.messages, AiGeneratedExtension);
}

export function aiMoveRemaining(move: AiMove): AiBudgetRemaining {
  return budgetRemaining(move.context, move.now);
}

