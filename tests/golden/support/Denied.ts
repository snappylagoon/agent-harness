import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";
import { SessionEventKind } from "@agent-harness/sessions/Events";

import type { AllowEntry } from "./AllowList";
import { TRACE_PROBLEM } from "./JournalVerifier";

export function deniedByPerson(session: string, reason: string, turn?: number): AllowEntry[] {
  const at = turn === undefined ? {} : { turn };
  return [
    { kind: AiAgentEventKind.ToolApprovalDenied, session, ...at, reason },
    { kind: AiAgentEventKind.ToolResult, field: "state", value: AiToolCallState.Denied, session, ...at, reason },
    { kind: AiAgentEventKind.TurnEnded, field: "state", value: AiTurnOutcome.Canceled, session, ...at, reason },
    { kind: SessionEventKind.TurnPersisted, session, ...at, reason: `${reason}: the turn is stored with the error that cancelled it` },
    { kind: TRACE_PROBLEM, field: "problem", value: "tool_call_count", session, reason: `${reason}: a denied call is a tool call of the trace, and in no count of dispatched calls` },
  ];
}
