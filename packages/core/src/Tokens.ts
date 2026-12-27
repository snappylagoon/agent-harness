
import { assertNever } from "@agent-harness/protocol/Never";
import { AiFileMedium } from "./Media";
import { aiFileMedium, aiIsDisplayOnlyPart } from "./Messages";
import type { AiContent, AiMessage } from "./Messages";
import { promptTokens } from "./TextTokens";

export { promptTokens, roughTextTokens } from "./TextTokens";

export type AiTokenCounter = (messages: readonly AiMessage[]) => number;

export const FILE_TOKENS = 1_600;
export const FILE_BYTES_PER_TOKEN = 40;
export const MESSAGE_OVERHEAD = 4;

// Shared immutable transcript parts recur in context sizing, cache decisions
// and request composition. Never retain the message after its owner releases it.
const counts = new WeakMap<AiContent, number>();
export function partTokens(part: AiContent): number {
  const prior = counts.get(part);
  if (prior !== undefined) return prior;
  const tokens = countPart(part);
  if (Object.isFrozen(part) && part.kind !== "tool_use" && part.kind !== "file") counts.set(part, tokens);
  return tokens;
}

function countPart(part: AiContent): number {
  switch (part.kind) {
    case "text":
      return aiIsDisplayOnlyPart(part) ? 0 : promptTokens(part.text);
    case "reasoning":
      return promptTokens(part.text);
    case "tool_use":
      return promptTokens(part.name) + promptTokens(JSON.stringify(part.input));
    case "tool_result":
      return promptTokens(part.output);
    case "file": {
      if (aiFileMedium(part) === AiFileMedium.Image || part.source.kind !== "bytes") {
        return FILE_TOKENS;
      }
      return Math.max(FILE_TOKENS, Math.ceil(part.source.data.length / FILE_BYTES_PER_TOKEN));
    }
    case "embedding":
    case "cache_point":
    case "extension":
      return 0;
    default:
      return assertNever(part, "content part");
  }
}

export function messageInputTokens(message: AiMessage): number {
  if (!message.role.sent) {
    return 0;
  }
  let total = MESSAGE_OVERHEAD;
  for (const part of message.content) {
    total += partTokens(part);
  }
  return total;
}

export const roughMessageTokens = messageInputTokens;

export const roughTokenCounter: AiTokenCounter = (messages) => {
  let total = 0;
  for (const message of messages) {
    total += messageInputTokens(message);
  }
  return total;
};

export function toolDefinitionTokens(tools: readonly unknown[]): number {
  return tools.reduce<number>((sum, tool) => sum + promptTokens(JSON.stringify(tool)), 0);
}

export type AiContextShares = {
  readonly system: number;
  readonly user: number;
  readonly assistant: number;
  readonly toolCall: number;
  readonly toolResult: number;
  readonly toolDefinitions: number;
};

export function roughContextShares(system: AiMessage | null, messages: readonly AiMessage[], tools: readonly unknown[] = []): AiContextShares {
  const shares = { system: 0, user: 0, assistant: 0, toolCall: 0, toolResult: 0, toolDefinitions: 0 };
  const roleKey = (message: AiMessage): "system" | "user" | "assistant" | "toolResult" => {
    switch (message.role.value) {
      case "system":
        return "system";
      case "assistant":
        return "assistant";
      case "tool":
        return "toolResult";
      default:
        return "user";
    }
  };
  for (const message of system === null ? messages : [system, ...messages]) {
    if (!message.role.sent) {
      continue;
    }
    const own = roleKey(message);
    shares[own] += MESSAGE_OVERHEAD;
    for (const part of message.content) {
      const key = part.kind === "tool_use" ? "toolCall" : part.kind === "tool_result" ? "toolResult" : own;
      shares[key] += partTokens(part);
    }
  }
  shares.toolDefinitions = toolDefinitionTokens(tools);
  return shares;
}
