import type { AiMessage } from "@agent-harness/core/Messages";
// Imported to register the step records: a stored one cannot be read back without them.
import "@agent-harness/agent/records/Messages";

/**
 * A turn's messages, stored as the loop's own `AiMessage`.
 *
 * Nothing of a message is defined again here: its role is `AiRole`, its parts are core's content, and the loop's own step
 * records (`agent/records/Messages`) are extension parts of a `step` message. A row is its turn, its place in it, and
 * the message as a typed document.
 *
 * `id` and `sequence` are the message's address: `id` is `AiMessage.id` (the journal assigns it when it appends the
 * message), `sequence` is its place in the turn.
 */
export type SessionMessage = {
  turnId: string;
  /** A copy of `message.id`, as the key; `sessionMessageOf` sets it. */
  id: string;
  /** Its place in the turn, from 0. */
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
