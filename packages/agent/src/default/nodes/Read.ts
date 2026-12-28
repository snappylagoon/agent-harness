
import { AiRole, aiMessageText } from "@agent-harness/core/Authoring";
import type { AiMessage } from "@agent-harness/core/Authoring";
import { aiAgentContextSentMessages } from "../../records/Context";
import type { AiAgentContext } from "../../records/Context";
import { hiddenIds } from "../../records/Messages";

export const AiRead = {
  Transcript: "transcript",
  Turn: "turn",
  LastUser: "last_user",
  LastAnswer: "last_answer",
} as const;
export type AiRead = (typeof AiRead)[keyof typeof AiRead];

export function messagesRead(context: AiAgentContext, of: AiRead): readonly AiMessage[] {
  let shown: readonly AiMessage[];
  if (of === AiRead.Turn) {
    const hidden = hiddenIds(context.messages);
    shown = context.turn.messages.filter((m) => m.role.sent && !(m.id !== null && hidden.has(m.id)));
  } else {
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
