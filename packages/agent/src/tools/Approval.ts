import {
  AiApprovalDuration,
  AiApprovalKind,
  AiAskSubjectSchema,
  askApproval,
  type AiAnswer,
  type AiApprovalAsk,
  type AiQuestionAsk,
  type AiResponder,
} from "@agent-harness/core/ask/index";
import { AiCallerKind, type AiCaller } from "@agent-harness/core/Caller";
import type { JsonValue } from "@agent-harness/core/Base";
import type { AiToolCall } from "./Call";
import { AiToolAccess, AiToolApproval, aiToolAccessRank, type AiToolSpec } from "./Contract";

/**
 * The approval port: a person's answer for one tool call, for its exact input.
 *
 * A tool that can write needs a person's approval before each call (`AiToolSpec.approval`). The loop holds the call and
 * asks while the person is there; how long it waits, and what a cancel or a timeout means, is the loop's.
 *
 * An approval is `core/ask`'s approve ask about a tool call: `askToolApproval` builds it from the call and its spec, so
 * what the person sees is the exact input they are approving, never the model's account of it. An `AiApprover` is the
 * one way a person answers: an ask in, a `boolean` (an approval) or an `AiAnswer` (anything) out.
 */

/**
 * The person: a function of an ask that answers it. An approval of a tool call (`ask.context.tool`, `.input`, `.access`)
 * may be answered with a `boolean`, which is by the caller, for that call. Anything else (a permission's duration, who
 * decided, why, and the model's questions) is answered with an `AiAnswer`.
 */
export type AiApprover = (ask: AiApprovalAsk | AiQuestionAsk) => Promise<AiAnswer | boolean>;

/** A `boolean` was returned for something that needs an `AiAnswer`: a question. The model is told, and the turn goes on. */
export class AiNotAnswerable extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiNotAnswerable";
  }
}

/**
 * An answer that is by nobody: the person did not say who they are, and the request has no caller. An approval is an
 * audit record, so it is never left unattributed.
 */
export class AiApprovalHasNoOne extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiApprovalHasNoOne";
  }
}

/**
 * `approver` as the callback `hold` takes: a `boolean` becomes the yes or no of an approval, and an answer that says no
 * one decided it is by the caller. No one to attribute an answer to is an error, and so is a `boolean` for a question.
 */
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

/**
 * The longest a person's yes to this tool may hold. A write or a delete may be answered once, for the turn, or for the
 * session (the person picks, up to this); what nobody classified, or a read made to ask anyway, is asked about every time.
 *
 * An approval beyond `once` is for **the tool, whatever its input**: a later call of it in the approval's reach runs
 * without asking, with any arguments. Only `once` is for one call's exact input; an approval UI that offers more must
 * say so.
 */
export function offeredDuration(spec: AiToolSpec): AiApprovalDuration {
  if (spec.approval === AiToolApproval.None || spec.access === AiToolAccess.Read) {
    return AiApprovalDuration.Once;
  }
  if (spec.access === AiToolAccess.Write || spec.access === AiToolAccess.Delete) {
    return AiApprovalDuration.Session;
  }
  return AiApprovalDuration.Once;
}

/**
 * Whether the run allows this call without asking: its access is at or below `level`, a person is the caller (what runs
 * on its own is a person's decision, made earlier), and the tool did not ask to be asked (a read with `approval=call`).
 * `unknown` is never covered: nobody classified it.
 */
export function autoApproved(spec: AiToolSpec, level: AiToolAccess | null | undefined, caller: AiCaller | null | undefined): boolean {
  if (level === null || level === undefined || caller === null || caller === undefined || caller.kind !== AiCallerKind.User) {
    return false;
  }
  if (spec.access === AiToolAccess.Unknown || aiToolAccessRank(spec.access) > aiToolAccessRank(level)) {
    return false;
  }
  return !(spec.access === AiToolAccess.Read && spec.approval === AiToolApproval.Call);
}

/**
 * The approval of one call, for its exact input (a yes with a longer duration covers the tool, whatever its input: see
 * `offeredDuration`). Its id is the call's, so asking again asks the same thing.
 */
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
