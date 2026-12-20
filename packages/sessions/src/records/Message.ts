import type { AiMessage } from "@agent-harness/core/Messages";
import "@agent-harness/agent/records/Messages";

export type SessionMessage = {
  turnId: string;
  id: string;
  sequence: number;
  message: AiMessage;
  createdAt: Date | null;
};

export function sessionMessageOf(turnId: string, sequence: number, message: AiMessage): SessionMessage {
  if (message.id === null || message.id === undefined) {
    throw new Error("a message is named before it is stored: the journal assigns its id");
  }
  return { turnId, id: message.id, sequence, message, createdAt: null };
}
