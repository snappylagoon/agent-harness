import type { AiToolCall, AiToolCallState } from "@agent-harness/agent/tools/Call";

/**
 * `SessionToolCall`, the one table that mutates: the loop's own `AiToolCall`, kept while a call is in flight.
 *
 * The call is not defined again here. This row stores that value as a typed document, and copies out only what a query
 * needs: the key, the state and the deadline (the sweeper scans by them), the `toolUseId`, a parked call's token, and
 * the call a repair replaces. Change it only through `sessionToolCallApply`, so the copies never drift from the document.
 */
export type SessionToolCall = {
  turnId: string;
  /** Copies of the call's own fields, below: `sessionToolCallOf` and `sessionToolCallApply` set them. */
  callId: string;
  toolUseId: string;
  state: AiToolCallState;
  deadline: Date | null;
  call: AiToolCall;
  /** The `callId` this call repairs: a repair is a new call, not a retry. */
  repairOf: string | null;
  /** Written only with parking. */
  parkedToken: string | null;
};

export function sessionToolCallOf(turnId: string, call: AiToolCall, repairOf: string | null = null): SessionToolCall {
  return {
    turnId,
    callId: call.callId,
    toolUseId: call.toolUseId,
    state: call.state,
    deadline: call.deadline,
    call,
    repairOf,
    parkedToken: null,
  };
}

/** Take the call a node reported (`aiToolCallMoved` already checked the step) and its indexed copies. */
export function sessionToolCallApply(row: SessionToolCall, call: AiToolCall): void {
  if (call.callId !== row.callId) {
    throw new Error("a row holds one call");
  }
  row.call = call;
  row.state = call.state;
  row.deadline = call.deadline;
}
