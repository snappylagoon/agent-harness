
import { repr } from "../Base";
import type { AiCaller } from "../Caller";
import { AiMessageSchema, AiRole, aiMessageEmbeddings, aiMessageFiles, aiMessageToolResults, aiMessageToolUses } from "../Messages";
import type { AiContent, AiFile, AiMessage, AiReasoning } from "../Messages";
import type { AiTool } from "../ToolDefinition";

export type AiConversationParts = {
  readonly system: AiMessage | null;
  readonly messages: readonly AiMessage[];
  readonly tools?: readonly AiTool[];
};

export function aiConversationIssue(conversation: AiConversationParts): string | null {
  const { system, messages } = conversation;
  if (system !== null && system.role !== AiRole.SYSTEM) {
    return "system must be a system message";
  }
  const sent = messages.filter((message) => message.role.sent);
  if (sent.some((message) => message.role === AiRole.SYSTEM)) {
    return "a system message belongs in `system`, not in `messages`";
  }
  if (sent.length === 0 || sent[0]?.role !== AiRole.USER) {
    return "the first message must be from the user";
  }
  if (sent.some((message) => aiMessageEmbeddings(message).length > 0)) {
    return "embedding content is a response and never part of a conversation";
  }
  const ids = [system, ...messages].map((message) => message?.id).filter((id): id is string => !!id);
  if (ids.length !== new Set(ids).size) {
    return "message ids must be unique within a conversation";
  }
  const names = (conversation.tools ?? []).map((tool) => tool.name);
  if (names.length !== new Set(names).size) {
    return "tool names must be unique";
  }
  return pairingIssue(messages);
}

export function aiMessagesAnswering(messages: readonly AiMessage[]): AiCaller | null {
  for (const message of [...messages].reverse()) {
    if (message.role === AiRole.USER) {
      return message.caller;
    }
  }
  return null;
}

export function aiMessagesSent(messages: readonly AiMessage[]): readonly AiMessage[] {
  return messages.every((message) => message.role.sent) ? messages : messages.filter((message) => message.role.sent);
}

export function aiMessagesWithoutReasoning(messages: readonly AiMessage[]): readonly AiMessage[] {
  return aiMessagesFilterReasoning(messages, () => false);
}

export function aiMessagesFilterReasoning(messages: readonly AiMessage[], keep: (part: AiReasoning) => boolean): readonly AiMessage[] {
  const dropped = (part: AiContent): boolean => part.kind === "reasoning" && !keep(part);
  if (!messages.some((message) => message.content.some(dropped))) {
    return messages;
  }
  const out: AiMessage[] = [];
  for (const message of messages) {
    const content = message.content.filter((part) => !dropped(part));
    if (content.length > 0) {
      out.push(AiMessageSchema.parse({ id: message.id, role: message.role, content, caller: message.caller }));
    }
  }
  return out;
}

export function aiMessagesFiles(messages: readonly AiMessage[]): readonly AiFile[] {
  return messages.flatMap((message) => aiMessageFiles(message));
}

export function aiMessagesOpenToolUseIds(messages: readonly AiMessage[]): readonly string[] {
  const answers = answersAfterLastCall(messages, false);
  return [...answers].filter(([, answered]) => !answered).map(([toolUseId]) => toolUseId);
}

export function aiMessagesCloseOpenToolCalls(
  messages: readonly AiMessage[],
  reason: string,
  options: { readonly messageId?: string | null } = {},
): readonly AiMessage[] {
  const openCalls = aiMessagesOpenToolUseIds(messages);
  if (openCalls.length === 0) {
    return messages;
  }
  const closing = AiMessageSchema.parse({
    id: options.messageId ?? null,
    role: AiRole.TOOL,
    content: openCalls.map((toolUseId) => ({ kind: "tool_result", toolUseId, output: reason, isError: true })),
  });
  return [...messages, closing];
}

function pairingIssue(messages: readonly AiMessage[]): string | null {
  try {
    answersAfterLastCall(messages, true);
  } catch (error) {
    if (error instanceof PairingError) {
      return error.message;
    }
    throw error;
  }
  return null;
}

class PairingError extends Error {}

function answersAfterLastCall(messages: readonly AiMessage[], check: boolean): Map<string, boolean> {
  let answers = new Map<string, boolean>();
  for (const message of messages) {
    if (!message.role.sent) {
      continue;
    }
    if (message.role === AiRole.TOOL) {
      for (const result of aiMessageToolResults(message)) {
        if (check && !answers.has(result.toolUseId)) {
          throw new PairingError(`tool_result ${repr(result.toolUseId)} answers no tool_use in the preceding assistant message`);
        }
        if (check && answers.get(result.toolUseId)) {
          throw new PairingError(`tool_use ${repr(result.toolUseId)} is answered more than once`);
        }
        answers.set(result.toolUseId, true);
      }
      continue;
    }
    if (check) {
      raiseIfUnanswered(answers, `the next ${message.role.value} message`);
    }
    answers = new Map(aiMessageToolUses(message).map((use) => [use.toolUseId, false]));
  }
  return answers;
}

function raiseIfUnanswered(answers: ReadonlyMap<string, boolean>, before: string): void {
  const openCalls = [...answers].filter(([, answered]) => !answered).map(([toolUseId]) => toolUseId);
  if (openCalls.length > 0) {
    throw new PairingError(`tool_use ${repr(openCalls)} unanswered before ${before}`);
  }
}
