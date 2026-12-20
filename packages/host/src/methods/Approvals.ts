
import {
  answerApproval,
  claimApproval,
  listApprovalInbox,
  listPendingApprovals,
  listWaiting,
  releaseApproval,
} from "@agent-harness/sessions/services";
import type {
  AnswerApprovalInput,
  AnswerApprovalOutput,
  ApprovalInboxPage,
  ClaimApprovalInput,
  ClaimApprovalOutput,
  ListApprovalInboxInput,
  ListPendingApprovalsInput,
  ListWaitingInput,
  ListWaitingOutput,
  PendingApproval,
  ReleaseApprovalInput,
} from "@agent-harness/sessions/services";
import { guarded } from "./Turns";
import type { TurnMethodsHost } from "./Turns";

export async function pending(host: TurnMethodsHost, input: ListPendingApprovalsInput): Promise<readonly PendingApproval[]> {
  return await guarded(() => host.withEnv((env) => listPendingApprovals(env, input)));
}

export async function answerAsk(host: TurnMethodsHost, input: AnswerApprovalInput): Promise<AnswerApprovalOutput> {
  return await guarded(() => host.withEnv((env) => answerApproval(env, input)));
}

export async function waiting(host: TurnMethodsHost, input: ListWaitingInput): Promise<ListWaitingOutput> {
  return await guarded(() => host.withEnv((env) => listWaiting(env, input)));
}

export async function inbox(host: TurnMethodsHost, input: ListApprovalInboxInput): Promise<ApprovalInboxPage> {
  return await guarded(() => host.withEnv((env) => listApprovalInbox(env, input)));
}

export async function claim(host: TurnMethodsHost, input: ClaimApprovalInput): Promise<ClaimApprovalOutput> {
  return await guarded(() => host.withEnv((env) => claimApproval(env, input)));
}

export async function release(host: TurnMethodsHost, input: ReleaseApprovalInput): Promise<{ readonly released: boolean }> {
  return await guarded(() => host.withEnv((env) => releaseApproval(env, input)));
}
