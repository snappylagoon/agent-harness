
import { assertNever } from "@agent-harness/protocol/Never";
import { AiFileMedium } from "./Media";
import { aiFileMedium, aiIsDisplayOnlyPart } from "./Messages";
import type { AiContent, AiMessage } from "./Messages";
import { roughTextTokens } from "./TextTokens";

export { roughTextTokens } from "./TextTokens";

export type AiTokenCounter = (messages: readonly AiMessage[]) => number;

export const FILE_TOKENS = 1_600;
export const FILE_BYTES_PER_TOKEN = 40;
export const MESSAGE_OVERHEAD = 4;

export function partTokens(part: AiContent): number {
  switch (part.kind) {
    case "text":
      return aiIsDisplayOnlyPart(part) ? 0 : roughTextTokens(part.text);
    case "reasoning":
      return roughTextTokens(part.text);
    case "tool_use":
      return roughTextTokens(part.name) + roughTextTokens(JSON.stringify(part.input));
    case "tool_result":
      return roughTextTokens(part.output);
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

export function roughMessageTokens(message: AiMessage): number {
  if (!message.role.sent) {
    return 0;
  }
  let total = MESSAGE_OVERHEAD;
  for (const part of message.content) {
    total += partTokens(part);
  }
  return total;
}

export const roughTokenCounter: AiTokenCounter = (messages) => {
  let total = 0;
  for (const message of messages) {
    total += roughMessageTokens(message);
  }
  return total;
};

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
  shares.toolDefinitions = tools.length === 0 ? 0 : roughTextTokens(JSON.stringify(tools));
  return shares;
}
