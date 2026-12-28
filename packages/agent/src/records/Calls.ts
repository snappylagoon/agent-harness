import { AiRole, aiMessageExtensions, aiMessageToolResults, aiMessageToolUses } from "@agent-harness/core/Authoring";
import type { AiMessage, AiToolResult } from "@agent-harness/core/Authoring";
import { AiToolCallSchema, AiToolCallState } from "../tools/Call";
import type { AiToolCall } from "../tools/Call";
import { AiToolErrorKind } from "../tools/Contract";
import type { AiToolError } from "../tools/Contract";
import {
  AiAnsweredExtension,
  AiApprovalExtension,
  AiAskExpiredExtension,
  AiToolClosedExtension,
  AiToolDispatchedExtension,
  AiToolErroredExtension,
  AiToolInputModifiedExtension,
  STEP,
} from "./Messages";
import type { AiAnswered, AiApproval, AiAskExpired, AiToolClosed, AiToolDispatched, AiToolErrored } from "./Messages";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";


export function callsOf(messages: readonly AiMessage[], options: { readonly step?: number } = {}): readonly AiToolCall[] {
  const step = options.step ?? 0;
  let at = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (asks(messages[i] as AiMessage)) {
      at = i;
      break;
    }
  }
  if (at < 0) {
    return [];
  }
  const source = messages[at] as AiMessage;
  const approvals = new Map<string, AiApproval>();
  const answers = new Map<string, AiAnswered>();
  const expiredAsks = new Map<string, AiAskExpired>();
  const dispatches = new Map<string, AiToolDispatched[]>();
  const failures = new Map<string, AiToolErrored>();
  const closings = new Map<string, AiToolClosed>();
  const inputs = new Map<string, Readonly<Record<string, unknown>>>();
  const results = new Map<string, { readonly result: AiToolResult; readonly messageId: string | null }>();
  for (const message of messages.slice(at + 1)) {
    if (message.role === AiRole.TOOL) {
      for (const result of aiMessageToolResults(message)) {
        results.set(result.toolUseId, { result, messageId: message.id });
      }
    } else if (message.role === STEP) {
      for (const part of aiMessageExtensions(message, AiApprovalExtension)) {
        approvals.set(part.toolUseId, part);
      }
      for (const part of aiMessageExtensions(message, AiAnsweredExtension)) {
        answers.set(part.toolUseId, part);
      }
      for (const part of aiMessageExtensions(message, AiAskExpiredExtension)) {
        expiredAsks.set(part.toolUseId, part);
      }
      for (const part of aiMessageExtensions(message, AiToolDispatchedExtension)) {
        dispatches.set(part.toolUseId, [...(dispatches.get(part.toolUseId) ?? []), part]);
      }
      for (const part of aiMessageExtensions(message, AiToolErroredExtension)) {
        failures.set(part.toolUseId, part);
      }
      for (const part of aiMessageExtensions(message, AiToolInputModifiedExtension)) {
        inputs.set(part.toolUseId, part.input);
      }
      for (const part of aiMessageExtensions(message, AiToolClosedExtension)) {
        closings.set(part.toolUseId, part);
      }
    }
  }
  const sourceId = source.id as string;
  const calls: AiToolCall[] = [];
  source.content.forEach((use, index) => {
    if (use.kind !== "tool_use") {
      return;
    }
    const key = use.toolUseId;
    const approval = approvals.get(key) ?? null;
    const answered = answers.get(key) ?? null;
    const expiredAsk = expiredAsks.get(key) ?? null;
    const sent = dispatches.get(key) ?? [];
    const failure = failures.get(key) ?? null;
    const closed = closings.get(key) ?? null;
    const found = results.get(key);
    const result = found?.result ?? null;
    const [state, error] = stateOf(approval, answered, expiredAsk, sent, failure, closed, result);
    calls.push(
      AiToolCallSchema.parse({
        callId: key,
        toolUseId: key,
        step,
        name: use.name,
        input: inputs.get(key) ?? use.input,
        state,
        attempt: Math.max(1, sent.length),
        sourceMessageId: sourceId,
        sourceContentIndex: index,
        caller: source.caller,
        resultMessageId: result !== null ? (found?.messageId ?? null) : null,
        decidedBy: approval !== null ? approval.by : answered !== null ? answered.answer.by : expiredAsk !== null ? "timeout" : null,
        dispatchedAt: sent.length > 0 ? (sent[sent.length - 1] as AiToolDispatched).at : null,
        error,
        result,
      }),
    );
  });
  return calls;
}

export function answersOf(messages: readonly AiMessage[]): Map<string, AiAnswered> {
  const found = new Map<string, AiAnswered>();
  for (const message of messages) {
    if (message.role === STEP) {
      for (const part of aiMessageExtensions(message, AiAnsweredExtension)) {
        found.set(part.toolUseId, part);
      }
    }
  }
  return found;
}

export function expiredAsksOf(messages: readonly AiMessage[]): Map<string, AiAskExpired> {
  const found = new Map<string, AiAskExpired>();
  for (const message of messages) {
    if (message.role === STEP) {
      for (const part of aiMessageExtensions(message, AiAskExpiredExtension)) {
        found.set(part.toolUseId, part);
      }
    }
  }
  return found;
}

function asks(message: AiMessage): boolean {
  return message.role === AiRole.ASSISTANT && aiMessageToolUses(message).length > 0 && message.id !== null;
}

function stateOf(
  approval: AiApproval | null,
  answered: AiAnswered | null,
  expiredAsk: AiAskExpired | null,
  sent: readonly AiToolDispatched[],
  failure: AiToolErrored | null,
  closed: AiToolClosed | null,
  result: AiToolResult | null,
): readonly [AiToolCallState, AiToolError | null] {
  const denied = approval !== null && !approval.approved;
  if (closed !== null) {
    if (closed.failed) {
      const lost: AiToolError = {
        kind: AiToolErrorKind.Target,
        code: AiErrorCode.ExecutorLost,
        message: closed.reason,
        retryable: false,
      };
      return [AiToolCallState.Failed, lost];
    }
    return [AiToolCallState.Canceled, null];
  }
  if (failure !== null) {
    return [AiToolCallState.Failed, failure.error];
  }
  if (denied) {
    const reason = approval !== null && approval.reason ? approval.reason : "the call was not approved";
    const code = approval?.code ?? (approval?.by === "timeout" ? AiErrorCode.ApprovalTimeout : AiErrorCode.ApprovalDenied);
    return [
      AiToolCallState.Denied,
      { kind: AiToolErrorKind.Denied, code, message: reason, retryable: false },
    ];
  }
  if (result !== null) {
    return [AiToolCallState.Succeeded, null];
  }
  if (sent.length > 0) {
    return [AiToolCallState.Running, null];
  }
  if (approval !== null || answered !== null || expiredAsk !== null) {
    return [AiToolCallState.Replied, null];
  }
  return [AiToolCallState.Pending, null];
}
