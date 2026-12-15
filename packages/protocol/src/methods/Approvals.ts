import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { cursorParam, limitParam, page } from "../wire/Pagination";
import { Id, OpenMap, Timestamp } from "../wire/Primitives";
import { Answer, AnswerDuration, Ask, PendingApproval, Reply, TurnState } from "../wire/Views";

const str = z.string();

/** An item of `approvals.waiting`: a turn of a viewable session that is `awaiting_approval` or `awaiting_input`. */
export const WaitingItem = z.object({
  session_id: Id,
  turn_id: Id,
  turn_state: TurnState,
  kind: z.enum(["approval", "question"]),
  ask_id: str,
  tool: str,
  input: OpenMap,
  title: str,
  description: str,
  deadline: Timestamp.nullable().optional(),
});

/** An item of `approvals.inbox`: a pending ask plus who holds it (only a live claim counts). */
export const InboxItem = PendingApproval.extend({
  claimed_by: z.string().nullable(),
  claim_expires_at: Timestamp.nullable(),
});

export const approvals = methodsOf([
  defineMethod({
    method: "approvals.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/sessions/{session_id}/approvals`, status: 200 },
    summary: "The pending asks raised in this session or any session below it (stored asks of sub-agent runs), oldest first",
    params: z.strictObject({ session_id: Id }),
    result: page(PendingApproval),
    errors: ["session_not_found"],
    scope: Scope.ApprovalsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "approvals.answer",
    transport: "rest+ws",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/sessions/{session_id}/approvals/{ask_id}/answer`, status: 200 },
    summary: "Answer a sub-agent's stored ask from the root session or any session on its path (recorded once)",
    params: z.strictObject({
      session_id: Id,
      ask_id: str,
      raised_session_id: Id.optional().meta({ description: "Needed when two asks below session_id carry the same ask_id" }),
      approved: z.boolean().optional().meta({ description: "Required unless the ask is a question" }),
      reason: str.optional(),
      duration: AnswerDuration.optional(),
      replies: z.array(Reply).optional(),
    }),
    result: z.object({ ask: Ask, answer: Answer }),
    errors: ["ask_not_found", "not_pending", "ambiguous_ask", "approval_needs_answer", "session_forbidden"],
    scope: Scope.TurnsRun,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "approvals.waiting",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/approvals/waiting`, status: 200 },
    summary: "Every turn of a viewable session waiting on a person, oldest first",
    params: z.strictObject({ cursor: cursorParam, limit: limitParam(1, 500).optional() }),
    result: page(WaitingItem),
    errors: [],
    scope: Scope.ApprovalsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "approvals.inbox",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/approvals/inbox`, status: 200 },
    summary: "The pending asks the caller may run the origin session of, oldest first, with their live claims",
    params: z.strictObject({ cursor: cursorParam, limit: limitParam(1, 100).optional() }),
    result: page(InboxItem),
    errors: [],
    scope: Scope.ApprovalsRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "approvals.claim",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/approvals/{approval_id}/claim`, status: 200 },
    summary: "Claim a pending ask for five minutes (advisory: an answer by someone else still settles it); refreshes the caller's own claim",
    params: z.strictObject({ approval_id: Id }),
    result: z.object({ approval_id: Id, claimed_by: str, expires_at: Timestamp }),
    errors: ["ask_not_found", "not_pending", "approval_claimed", "session_forbidden"],
    scope: Scope.TurnsRun,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "approvals.release",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/approvals/{approval_id}/release`, status: 200 },
    summary: "Release the caller's own claim on a pending ask",
    params: z.strictObject({ approval_id: Id }),
    result: z.object({ released: z.boolean() }),
    errors: ["ask_not_found", "not_pending", "approval_claimed", "session_forbidden"],
    scope: Scope.TurnsRun,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
