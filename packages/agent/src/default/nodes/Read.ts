/** What an operation node reads of the conversation, and the messages that read gives. */

import { AiRole, aiMessageText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { aiAgentContextSentMessages } from "../../records/Context";
import type { AiAgentContext } from "../../records/Context";
import { hiddenIds } from "../../records/Messages";

/** What an operation node reads of the conversation. */
export const AiRead = {
  /** Every message the model is shown. */
  Transcript: "transcript",
  /** This turn's messages. */
  Turn: "turn",
  /** The latest user message. */
  LastUser: "last_user",
  /** The latest assistant message that says something. */
  LastAnswer: "last_answer",
} as const;
export type AiRead = (typeof AiRead)[keyof typeof AiRead];

/** The messages `of` names, as the model would see them: records and hidden attempts left out. */
export function messagesRead(context: AiAgentContext, of: AiRead): readonly AiMessage[] {
  let shown: readonly AiMessage[];
  if (of === AiRead.Turn) {
    const hidden = hiddenIds(context.messages);
    shown = context.turn.messages.filter((m) => m.role.sent && !(m.id !== null && hidden.has(m.id)));
  } else {
    // in the order the model reads them: a summary stands where the first message it covers was
    shown = aiAgentContextSentMessages(context);
  }
  if (of === AiRead.LastUser) {
    return shown.filter((m) => m.role === AiRole.USER).slice(-1);
  }
  if (of === AiRead.LastAnswer) {
    return shown.filter((m) => m.role === AiRole.ASSISTANT && aiMessageText(m).trim() !== "").slice(-1);
  }
  return shown;
}
