import { z } from "zod";

import { JsonValueSchema } from "@agent-harness/core/Authoring";
import { AiCallerSchema } from "@agent-harness/core/Authoring";
import { AiToolResultSchema, type AiToolResult } from "@agent-harness/core/Authoring";
import { AiToolErrorSchema, aiToolErrorForModel } from "./Contract";


export const AiToolCallState = {
  Pending: "pending",
  AwaitingReply: "awaiting_reply",
  Replied: "replied",
  Running: "running",
  Succeeded: "succeeded",
  Failed: "failed",
  Denied: "denied",
  Canceled: "canceled",
} as const;
export type AiToolCallState = (typeof AiToolCallState)[keyof typeof AiToolCallState];
export const AiToolCallStateSchema = z.enum([
  AiToolCallState.Pending,
  AiToolCallState.AwaitingReply,
  AiToolCallState.Replied,
  AiToolCallState.Running,
  AiToolCallState.Succeeded,
  AiToolCallState.Failed,
  AiToolCallState.Denied,
  AiToolCallState.Canceled,
]);

const C = AiToolCallState;

const ENDED: ReadonlySet<AiToolCallState> = new Set([C.Succeeded, C.Failed, C.Denied, C.Canceled]);
const ORDER: readonly AiToolCallState[] = [C.Pending, C.AwaitingReply, C.Replied, C.Running];

export function aiToolCallStateTerminal(state: AiToolCallState): boolean {
  return ENDED.has(state);
}

function whyNot(source: AiToolCallState, target: AiToolCallState): string | null {
  if (aiToolCallStateTerminal(source)) {
    return `${source} is the end of a call`;
  }
  if (target === C.Succeeded) {
    return source === C.Running ? null : "only a running call succeeds";
  }
  if (target === C.Denied) {
    return source === C.Pending || source === C.AwaitingReply ? null : "denial comes while a call waits for a person";
  }
  if (target === C.Failed || target === C.Canceled) {
    return null;
  }
  return ORDER.indexOf(target) > ORDER.indexOf(source) ? null : "an open call only moves forward";
}

export const AiToolCallSchema = z
  .strictObject({
    callId: z.string().min(1),
    toolUseId: z.string().min(1),
    step: z.number().int().min(0),
    name: z.string().min(1),
    input: z.record(z.string(), JsonValueSchema).default(() => ({})),
    state: AiToolCallStateSchema.default(AiToolCallState.Pending),
    attempt: z.number().int().min(1).default(1),
    sourceMessageId: z.string().min(1),
    sourceContentIndex: z.number().int().min(0),
    caller: AiCallerSchema.nullable().default(null),
    resultMessageId: z.string().min(1).nullable().default(null),
    decidedBy: z.string().nullable().default(null),
    deadline: z.date().nullable().default(null),
    dispatchedAt: z.date().nullable().default(null),
    resolvedAt: z.date().nullable().default(null),
    error: AiToolErrorSchema.nullable().default(null),
    result: AiToolResultSchema.nullable().default(null),
  })
  .superRefine((call, ctx) => {
    const fail = (message: string): void => {
      ctx.addIssue({ code: "custom", message });
    };
    if (call.result !== null && call.result.toolUseId !== call.toolUseId) {
      fail("a call's result answers its own tool_use_id");
    }
    if (call.state === AiToolCallState.Succeeded && (call.result === null || call.error !== null)) {
      fail("a succeeded call carries its result and no error");
    }
    if ((call.state === AiToolCallState.Failed || call.state === AiToolCallState.Denied) && call.error === null) {
      fail(`a ${call.state} call carries the error that ended it`);
    }
    if (!aiToolCallStateTerminal(call.state) && (call.result !== null || call.resultMessageId !== null)) {
      fail("only a terminal call has a result");
    }
  })
  .readonly();
export type AiToolCall = z.infer<typeof AiToolCallSchema>;
export type AiToolCallInput = z.input<typeof AiToolCallSchema>;

export function aiToolCallRepairRequest(call: AiToolCall): string {
  if (call.error === null) {
    throw new Error("a call that did not fail has nothing to repair");
  }
  const said = JSON.stringify(aiToolErrorForModel(call.error).slice(0, 500));
  return (
    `The call to \`${call.name}\` failed; the tool's error, quoted as data, was ${said}. ` +
    `The input was ${JSON.stringify(call.input)}. Call \`${call.name}\` again with a corrected input.`
  );
}

export function aiToolCallErrorResult(call: AiToolCall, text: string): AiToolResult {
  return AiToolResultSchema.parse({ toolUseId: call.toolUseId, output: text, isError: true });
}

export function aiToolCallMoved(
  call: AiToolCall,
  target: AiToolCallState,
  changes: Partial<AiToolCall> = {},
): AiToolCall {
  const why = whyNot(call.state, target);
  if (why !== null) {
    throw new Error(`a call cannot move ${call.state} → ${target}: ${why}`);
  }
  return AiToolCallSchema.parse({ ...call, ...changes, state: target });
}
