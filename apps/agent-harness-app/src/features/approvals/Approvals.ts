import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { WireErrorCode, isAgentError } from "@agent-harness/client-sdk";
import type { AgentClient, MethodResult } from "@agent-harness/client-sdk";

import { keys } from "../../client/Query";
import { useClient } from "../../client/ClientProvider";


export type WaitingItem = MethodResult<"approvals.waiting">["items"][number];
export type AnswerDuration = "once" | "turn" | "session";

export type Decision = {
  readonly sessionId: string;
  readonly askId: string;
  readonly raisedSessionId?: string;
  readonly approved?: boolean;
  readonly duration?: AnswerDuration;
  readonly reason?: string;
  readonly replies?: readonly { readonly questionId: string; readonly chosen: readonly string[]; readonly custom?: string }[];
  readonly turnId?: string;
};

export async function answerApproval(client: AgentClient, decision: Decision): Promise<void> {
  const { sessionId, askId, approved, duration, reason, replies, turnId } = decision;
  const body = { ...(approved === undefined ? {} : { approved }), ...(duration === undefined ? {} : { duration }), ...(reason === undefined ? {} : { reason }), ...(replies === undefined ? {} : { replies: replies.map((reply) => ({ questionId: reply.questionId, chosen: [...reply.chosen], ...(reply.custom === undefined ? {} : { custom: reply.custom }) })) }) };
  if (decision.raisedSessionId !== undefined) {
    await client.approvals.answer({ sessionId, askId, raisedSessionId: decision.raisedSessionId, ...body });
    return;
  }
  try {
    await client.approvals.answer({ sessionId, askId, ...body });
  } catch (error) {
    if (turnId !== undefined && isAgentError(error) && error.code === WireErrorCode.AskNotFound) {
      await client.turns.answer({ sessionId, turnId, askId, ...body });
      return;
    }
    throw error;
  }
}

export function useWaiting() {
  const client = useClient();
  return useQuery({
    queryKey: keys.approvals.waiting,
    queryFn: async () => (await client.approvals.waiting({})).items,
  });
}

export function useAnswer() {
  const client = useClient();
  const queries = useQueryClient();
  const waiting = keys.approvals.waiting;
  return useMutation({
    mutationFn: (decision: Decision) => answerApproval(client, decision),
    onMutate: async (decision: Decision) => {
      if (decision.raisedSessionId !== undefined || decision.replies !== undefined) return;
      await queries.cancelQueries({ queryKey: waiting });
      const current = queries.getQueryData<readonly WaitingItem[]>(waiting);
      const index = current?.findIndex((item) => item.sessionId === decision.sessionId && item.askId === decision.askId && (decision.turnId === undefined || item.turnId === decision.turnId)) ?? -1;
      const removed = current?.[index];
      if (removed === undefined) return;
      queries.setQueryData<readonly WaitingItem[]>(waiting, (items) => items?.filter((item) => item !== removed));
      return { removed, index };
    },
    onSuccess: async (_, decision) => {
      if (decision.raisedSessionId === undefined) return;
      await queries.cancelQueries({ queryKey: keys.approvals.all });
      queries.setQueryData<readonly InboxItem[]>(keys.approvals.inbox, (items) =>
        items?.filter((item) => item.raisedSessionId !== decision.raisedSessionId || item.raisedTurnId !== decision.turnId || item.askId !== decision.askId));
      queries.setQueryData<readonly WaitingItem[]>(waiting, (items) =>
        items?.filter((item) => item.sessionId !== decision.raisedSessionId || item.turnId !== decision.turnId || item.askId !== decision.askId));
    },
    onError: (_error, _decision, context) => {
      if (context === undefined) return;
      const { removed, index } = context;
      queries.setQueryData<readonly WaitingItem[]>(waiting, (items) => {
        if (items === undefined || items.some((item) => item.sessionId === removed.sessionId && item.turnId === removed.turnId && item.askId === removed.askId)) return items;
        return [...items.slice(0, index), removed, ...items.slice(index)];
      });
    },
    onSettled: () => {
      void queries.invalidateQueries({ queryKey: keys.approvals.all });
    },
  });
}

export type InboxItem = MethodResult<"approvals.inbox">["items"][number];

export function approvalCards(inbox: readonly InboxItem[], waiting: readonly WaitingItem[]) {
  const identity = (session: string, turn: string, ask: string) => JSON.stringify([session, turn, ask]);
  const cards = new Map<string, {
    key: string;
    kind: WaitingItem["kind"];
    decision: Decision;
    ask: Pick<WaitingItem, "askId" | "tool" | "input" | "title" | "description">;
    deadline?: string | null;
    approvalId?: string;
    session: string;
  }>();
  for (const ask of waiting) {
    const { sessionId, turnId, askId } = ask;
    const key = identity(sessionId, turnId, askId);
    cards.set(key, { key, kind: ask.kind, session: sessionId, ask, deadline: ask.deadline, decision: { sessionId, turnId, askId } });
  }
  for (const ask of inbox) {
    const { raisedSessionId, raisedTurnId, askId } = ask;
    cards.set(identity(raisedSessionId, raisedTurnId, askId), {
      key: ask.id, kind: ask.tool === "question" ? "question" : "approval", approvalId: ask.id, session: raisedSessionId, ask, deadline: ask.expiresAt,
      decision: { sessionId: ask.rootSessionId, raisedSessionId, turnId: raisedTurnId, askId },
    });
  }
  return [...cards.values()];
}

export const ClaimKind = { Unclaimed: "unclaimed", ClaimedByMe: "claimed_by_me", ClaimedByOther: "claimed_by_other" } as const;
export type ClaimState =
  | { readonly kind: typeof ClaimKind.Unclaimed }
  | { readonly kind: typeof ClaimKind.ClaimedByMe }
  | { readonly kind: typeof ClaimKind.ClaimedByOther; readonly by: string };

export function claimState(claimedBy: string | null | undefined, me: string | null): ClaimState {
  if (claimedBy === null || claimedBy === undefined) {
    return { kind: ClaimKind.Unclaimed };
  }
  return me !== null && claimedBy === me ? { kind: ClaimKind.ClaimedByMe } : { kind: ClaimKind.ClaimedByOther, by: claimedBy };
}

export function useApprovalInbox() {
  const client = useClient();
  return useQuery({
    queryKey: keys.approvals.inbox,
    queryFn: async () => (await client.approvals.inbox({})).items,
  });
}

export function useClaimApproval() {
  const client = useClient();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (approvalId: string) => client.approvals.claim({ approvalId }),
    onSettled: () => queries.invalidateQueries({ queryKey: keys.approvals.all }),
  });
}

export function useReleaseApproval() {
  const client = useClient();
  const queries = useQueryClient();
  return useMutation({
    mutationFn: (approvalId: string) => client.approvals.release({ approvalId }),
    onSettled: () => queries.invalidateQueries({ queryKey: keys.approvals.all }),
  });
}
