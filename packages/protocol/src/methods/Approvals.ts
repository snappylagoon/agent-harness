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
]);
