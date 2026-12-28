import type { AiContent } from "@agent-harness/core/Authoring";
import { REPAIR_REQUESTED_EXTENSION, SUMMARIZED_EXTENSION } from "@agent-harness/protocol/TranscriptMessages";
import type { SessionMessage, SessionToolCall } from "./records";

/** The content kinds a transcript read sends to a client. */
const SHOWN_PARTS: ReadonlySet<string> = new Set(["text", "reasoning", "tool_use", "tool_result", "file"]);

/** The messages the step records of a turn take out of its transcript: summary messages, and repair requests of calls that cannot be retried. */
export function hiddenMessageIds(messages: readonly SessionMessage[], toolCalls: readonly SessionToolCall[]): ReadonlySet<string> {
  const nonRetryable = new Set(
    toolCalls.filter((stored) => (stored.call.error as { retryable?: unknown } | null | undefined)?.retryable === false).map((stored) => stored.toolUseId),
  );
  const hidden = new Set<string>();
  for (const entry of messages) {
    if (entry.message.role.sent) continue;
    for (const part of entry.message.content) {
      if (part.kind !== "extension") continue;
      const ext = part as unknown as Readonly<Record<string, unknown>>;
      if (ext["type"] === SUMMARIZED_EXTENSION && typeof ext["summaryMessageId"] === "string") {
        hidden.add(ext["summaryMessageId"]);
      } else if (
        ext["type"] === REPAIR_REQUESTED_EXTENSION &&
        typeof ext["messageId"] === "string" &&
        Array.isArray(ext["toolUseIds"]) &&
        ext["toolUseIds"].some((id) => typeof id === "string" && nonRetryable.has(id))
      ) {
        hidden.add(ext["messageId"]);
      }
    }
  }
  return hidden;
}

export const shownParts = (entry: SessionMessage): AiContent[] => entry.message.content.filter((part) => SHOWN_PARTS.has(part.kind));

export const isShownMessage = (entry: SessionMessage, hidden: ReadonlySet<string>): boolean =>
  entry.message.role.sent &&
  !hidden.has(entry.id) &&
  (entry.message.id === null || entry.message.id === undefined || !hidden.has(entry.message.id)) &&
  shownParts(entry).length > 0;
