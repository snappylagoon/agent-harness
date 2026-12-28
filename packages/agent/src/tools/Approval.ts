import {
  AiApprovalDuration,
  AiApprovalKind,
  AiAskSubjectSchema,
  askApproval,
  type AiAnswer,
  type AiApprovalAsk,
  type AiQuestionAsk,
  type AiResponder,
} from "@agent-harness/core/Authoring";
import { AiCallerKind, type AiCaller } from "@agent-harness/core/Authoring";
import type { JsonValue } from "@agent-harness/core/Authoring";
import type { AiToolCall } from "./Call";
import { AiToolAccess, AiToolApproval, aiToolAccessRank, type AiToolSpec } from "./Contract";


export type AiApprover = (ask: AiApprovalAsk | AiQuestionAsk) => Promise<AiAnswer | boolean>;

export class AiNotAnswerable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiNotAnswerable";
  }
}

export class AiApprovalHasNoOne extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiApprovalHasNoOne";
  }
}

export function attributed(approver: AiApprover, caller: AiCaller | null, now: () => Date): AiResponder {
  return async (ask: AiApprovalAsk | AiQuestionAsk): Promise<AiAnswer> => {
    const given = await approver(ask);
    if (typeof given === "boolean") {
      if (ask.kind !== "approval") {
        throw new AiNotAnswerable("a question needs an AiAnswer with its replies, not a bool");
      }
      const by = caller !== null ? caller.id : null;
      if (by === null) {
        throw new AiApprovalHasNoOne("a bool is the caller's yes or no, and the request has no caller: give `caller`");
      }
      return { askId: ask.id, by, at: now(), outcome: "answered", approved: given, reason: "", duration: null, replies: [] };
    }
    if (given.by !== null) {
      return given;
    }
    if (caller === null) {
      throw new AiApprovalHasNoOne("an answer says no one decided it, and the request has no caller: give `caller` or say `by`");
    }
    return { ...given, by: caller.id };
  };
}

export function offeredDuration(spec: AiToolSpec): AiApprovalDuration {
  if (spec.approval === AiToolApproval.None || spec.access === AiToolAccess.Read) {
    return AiApprovalDuration.Once;
  }
  if (spec.access === AiToolAccess.Write || spec.access === AiToolAccess.Delete) {
    return AiApprovalDuration.Session;
  }
  return AiApprovalDuration.Once;
}

export function autoApproved(spec: AiToolSpec, level: AiToolAccess | null | undefined, caller: AiCaller | null | undefined): boolean {
  if (level === null || level === undefined || caller === null || caller === undefined || caller.kind !== AiCallerKind.User) {
    return false;
  }
  if (spec.access === AiToolAccess.Unknown || aiToolAccessRank(spec.access) > aiToolAccessRank(level)) {
    return false;
  }
  return !(spec.access === AiToolAccess.Read && spec.approval === AiToolApproval.Call);
}

export function askToolApproval(call: AiToolCall, spec: AiToolSpec): AiApprovalAsk {
  const context: Record<string, JsonValue> = {
    tool: call.name,
    input: call.input,
    access: spec.access,
    duration: offeredDuration(spec),
    call_id: call.callId,
    ...(spec.accessReason ? { access_reason: spec.accessReason } : {}),
  };
  return askApproval(AiApprovalKind.Tool, {
    id: `approve:${call.toolUseId}`,
    title: `Allow ${call.name}?`,
    description: spec.tool.description || "",
    subject: AiAskSubjectSchema.parse({ kind: "tool_call", id: call.toolUseId, summary: call.name }),
    context,
  });
}
