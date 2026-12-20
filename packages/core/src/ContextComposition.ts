
import { aiFileMedium } from "./Messages";
import type { AiMessage } from "./Messages";
import { MESSAGE_OVERHEAD, partTokens, roughTextTokens } from "./Tokens";

export const ContextKind = {
  System: "system",
  Skill: "skill",
  Instructions: "instructions",
  MemoryRecall: "memory",
  ToolDefinition: "tool_definition",
  User: "user",
  Assistant: "assistant",
  ToolCall: "tool_call",
  ToolResult: "tool_result",
  File: "file",
} as const;
export type ContextKind = (typeof ContextKind)[keyof typeof ContextKind];

export type AiSystemPartKind = typeof ContextKind.System | typeof ContextKind.Skill | typeof ContextKind.Instructions;

export type AiSystemPart = { readonly kind: AiSystemPartKind; readonly name: string; readonly text: string };

export type AiContextComponent = {
  readonly kind: ContextKind;
  readonly name: string | null;
  readonly tokens: number;
};

const RECALL_MESSAGE_ID = "memory-recall";

type Request = {
  readonly system: AiMessage | null;
  readonly messages: readonly AiMessage[];
  readonly tools: readonly { readonly name: string }[];
};

export function roughContextComponents(request: Request, systemParts: readonly AiSystemPart[] = []): AiContextComponent[] {
  const out = new Map<string, { kind: ContextKind; name: string | null; tokens: number }>();
  const add = (kind: ContextKind, name: string | null, tokens: number): void => {
    if (tokens <= 0) {
      return;
    }
    const key = `${kind}\u0000${name ?? ""}`;
    const held = out.get(key);
    if (held === undefined) {
      out.set(key, { kind, name, tokens });
    } else {
      held.tokens += tokens;
    }
  };
  const system = request.system;
  if (system !== null && system.role.sent) {
    let total = MESSAGE_OVERHEAD;
    for (const part of system.content) {
      total += partTokens(part);
    }
    let named = 0;
    for (const part of systemParts) {
      if (part.kind === ContextKind.System) {
        continue;
      }
      const tokens = roughTextTokens(part.text);
      named += tokens;
      add(part.kind, part.name, tokens);
    }
    add(ContextKind.System, null, Math.max(total - named, 0));
  }
  const toolNames = new Map<string, string>();
  for (const message of request.messages) {
    for (const part of message.content) {
      if (part.kind === "tool_use") {
        toolNames.set(part.toolUseId, part.name);
      }
    }
  }
  for (const message of request.messages) {
    if (!message.role.sent) {
      continue;
    }
    if (message.id !== null && (message.id === RECALL_MESSAGE_ID || message.id.startsWith(`${RECALL_MESSAGE_ID}:`))) {
      let total = MESSAGE_OVERHEAD;
      for (const part of message.content) {
        total += partTokens(part);
      }
      add(ContextKind.MemoryRecall, null, total);
      continue;
    }
    const own = message.role.value === "assistant" ? ContextKind.Assistant : message.role.value === "tool" ? ContextKind.ToolResult : ContextKind.User;
    add(own, null, MESSAGE_OVERHEAD);
    for (const part of message.content) {
      if (part.kind === "tool_use") {
        add(ContextKind.ToolCall, part.name, partTokens(part));
      } else if (part.kind === "tool_result") {
        add(ContextKind.ToolResult, toolNames.get(part.toolUseId) ?? null, partTokens(part));
      } else if (part.kind === "file") {
        add(ContextKind.File, aiFileMedium(part), partTokens(part));
      } else {
        add(own, null, partTokens(part));
      }
    }
  }
  for (const tool of request.tools) {
    add(ContextKind.ToolDefinition, tool.name, roughTextTokens(JSON.stringify(tool)));
  }
  return [...out.values()];
}

export function apportion(weights: readonly number[], total: number): number[] {
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  if (sum <= 0 || total <= 0) {
    return weights.map(() => 0);
  }
  const exact = weights.map((weight) => (weight * total) / sum);
  const whole = exact.map((value) => Math.floor(value));
  let rest = total - whole.reduce((acc, value) => acc + value, 0);
  const order = exact.map((value, index) => ({ index, fraction: value - Math.floor(value) })).sort((a, b) => b.fraction - a.fraction || a.index - b.index);
  for (const { index } of order) {
    if (rest <= 0) {
      break;
    }
    whole[index] = (whole[index] ?? 0) + 1;
    rest -= 1;
  }
  return whole;
}
