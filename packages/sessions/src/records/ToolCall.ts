import { type AiToolCall, AiToolCallState } from "@agent-harness/agent/tools/Call";

export { AiToolCallState as SessionToolCallState };

export type SessionToolCall = {
  turnId: string;
  callId: string;
  toolUseId: string;
  state: AiToolCallState;
  deadline: Date | null;
  call: AiToolCall;
  repairOf: string | null;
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

export function sessionToolCallApply(row: SessionToolCall, call: AiToolCall): void {
  if (call.callId !== row.callId) {
    throw new Error("a row holds one call");
  }
  row.call = call;
  row.state = call.state;
  row.deadline = call.deadline;
}
