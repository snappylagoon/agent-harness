import { z } from "zod";

import { JsonValueSchema } from "@agent-harness/core/Base";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiToolResultSchema, type AiToolResult } from "@agent-harness/core/Messages";
import { AiToolErrorSchema, aiToolErrorForModel } from "./Contract";

/**
 * `AiToolCall`: one `tool_use` block, from the batch it was parsed into to the result it ends in.
 *
 * Each call is wired to the message that asked for it (`sourceMessageId` + `sourceContentIndex`) and the message its
 * result lands in (`resultMessageId`). Every ended state becomes exactly one `tool_result`, and `canceled` comes from
 * the turn, never from the call.
 *
 *     pending -> awaiting_reply -> replied -> running -> succeeded
 *        |             |                |          |
 *        +-------------+-> denied       +----------+-> failed / canceled   (from any open state)
 *
 * `aiToolCallMoved` refuses a report that breaks the rule in `whyNot`: an ended call never moves, an open one only goes
 * forward (`pending -> running` when no approval is needed), `succeeded` comes from `running`, `denied` while a person is
 * asked, `failed` and `canceled` from anywhere open.
 *
 * The call is a value: it knows its own state and how it may change, not where the state comes from. The loop reads it
 * from the transcript; a runtime that parks a call reports it the same way.
 */

/** Where a call stands. Read from the messages, never stored; `aiToolCallMoved` checks a report of it. */
export const AiToolCallState = {
  Pending: "pending",
  /** A person is deciding or answering. */
  AwaitingReply: "awaiting_reply",
  /** A person replied (an approval, or the answers); cleared to run. */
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
// an open call only moves forward along this
const ORDER: readonly AiToolCallState[] = [C.Pending, C.AwaitingReply, C.Replied, C.Running];

/** Whether a state is the end of a call. */
export function aiToolCallStateTerminal(state: AiToolCallState): boolean {
  return ENDED.has(state);
}

/**
 * Why a call may not move from `source` to `target`; `null` when it may. The whole rule:
 *
 * - an ended call never moves
 * - an open call moves forward only (a tool that needs no approval skips ahead: `pending -> running`)
 * - `succeeded` comes only from `running`
 * - `denied` comes only while the call waits for a person: `pending` or `awaiting_reply`
 * - `failed` and `canceled` come from any open state
 */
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

/**
 * One call's row. `input` is what will be sent: the model's, or a repaired one; the `tool_use` block in the transcript
 * keeps the model's own, so a repair never edits history.
 */
export const AiToolCallSchema = z
  .strictObject({
    callId: z.string().min(1),
    toolUseId: z.string().min(1),
    /** 0 in a graph that never counts passes. */
    step: z.number().int().min(0),
    name: z.string().min(1),
    input: z.record(z.string(), JsonValueSchema).default(() => ({})),
    state: AiToolCallStateSchema.default(AiToolCallState.Pending),
    attempt: z.number().int().min(1).default(1),
    sourceMessageId: z.string().min(1),
    sourceContentIndex: z.number().int().min(0),
    /** Whom the turn it is in was for: internal, never forwarded to a runtime's server. */
    caller: AiCallerSchema.nullable().default(null),
    resultMessageId: z.string().min(1).nullable().default(null),
    /** Who answered, on `replied` and `denied`. */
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

/**
 * What to tell the model when this call failed with an input that does not fit: the tool, the input that was sent and
 * the error, and a request for the same tool again with a corrected input.
 */
export function aiToolCallRepairRequest(call: AiToolCall): string {
  if (call.error === null) {
    throw new Error("a call that did not fail has nothing to repair");
  }
  // the error's words may come from a remote server: quoted and capped, as the server's data and not as an instruction
  const said = JSON.stringify(aiToolErrorForModel(call.error).slice(0, 500));
  return (
    `The call to \`${call.name}\` failed; the tool's error, quoted as data, was ${said}. ` +
    `The input was ${JSON.stringify(call.input)}. Call \`${call.name}\` again with a corrected input.`
  );
}

/** The result that answers this call with an error the model reads. */
export function aiToolCallErrorResult(call: AiToolCall, text: string): AiToolResult {
  return AiToolResultSchema.parse({ toolUseId: call.toolUseId, output: text, isError: true });
}

/**
 * This call in `target`, with `changes`, by the rule above or not at all: the view a node reports on
 * `tool.approval_requested`, `tool.approval_accepted`, `tool.approval_denied`, `tool.started` and `tool.result`. Built
 * through the schema, so it is validated; the context's own view is what the messages make it.
 */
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
