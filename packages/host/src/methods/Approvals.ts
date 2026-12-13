/**
 * The host's approval methods (docs/specs/PROTOCOL_CATALOGUE.md, 4.4 and 5): the asks a sub-agent raised at the root session
 * (`listPendingApprovals`, `answerApproval`), and what waits on a person across every session the caller may view
 * (`listWaiting`). Thin over the services; `Host.ts` delegates to them in one line.
 */

import {
  answerApproval,
  listPendingApprovals,
  listWaiting,
} from "@agent-harness/sessions/services";
import type {
  AnswerApprovalInput,
  AnswerApprovalOutput,
  ListPendingApprovalsInput,
  ListWaitingInput,
  ListWaitingOutput,
  PendingApproval,
} from "@agent-harness/sessions/services";
import { guarded } from "./Turns";
import type { TurnMethodsHost } from "./Turns";

/** `approvals.list`: the pending asks raised in the session or below it, oldest first. The caller must view the session. */
export async function pending(host: TurnMethodsHost, input: ListPendingApprovalsInput): Promise<readonly PendingApproval[]> {
  return await guarded(() => host.withEnv((env) => listPendingApprovals(env, input)));
}

/**
 * `approvals.answer`: recorded once (a second answerer gets `not_pending`), committed by the service before the waiting run is woken.
 * `outcome: "declined"` turns a question or an approval down without answering it.
 */
export async function answerAsk(host: TurnMethodsHost, input: AnswerApprovalInput): Promise<AnswerApprovalOutput> {
  return await guarded(() => host.withEnv((env) => answerApproval(env, input)));
}

/** `approvals.waiting`: every turn of a session the caller may view that waits on a person, one item per ask, oldest first. */
export async function waiting(host: TurnMethodsHost, input: ListWaitingInput): Promise<ListWaitingOutput> {
  return await guarded(() => host.withEnv((env) => listWaiting(env, input)));
}
