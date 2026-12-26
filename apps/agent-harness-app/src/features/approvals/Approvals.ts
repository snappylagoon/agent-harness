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
  readonly approved?: boolean;
  readonly duration?: AnswerDuration;
  readonly reason?: string;
  readonly replies?: readonly { readonly questionId: string; readonly chosen: readonly string[]; readonly custom?: string }[];
  readonly turnId?: string;
};

export async function answerApproval(client: AgentClient, decision: Decision): Promise<void> {
  const { sessionId, askId, approved, duration, reason, replies, turnId } = decision;
  const body = { ...(approved === undefined ? {} : { approved }), ...(duration === undefined ? {} : { duration }), ...(reason === undefined ? {} : { reason }), ...(replies === undefined ? {} : { replies: replies.map((reply) => ({ questionId: reply.questionId, chosen: [...reply.chosen], ...(reply.custom === undefined ? {} : { custom: reply.custom }) })) }) };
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
  return useMutation({
    mutationFn: (decision: Decision) => answerApproval(client, decision),
    onMutate: async (decision: Decision) => {
      await queries.cancelQueries({ queryKey: keys.approvals.waiting });
      const previous = queries.getQueryData<readonly WaitingItem[]>(keys.approvals.waiting);
      if (previous !== undefined) {
        queries.setQueryData<readonly WaitingItem[]>(
          keys.approvals.waiting,
          previous.filter((item) => !(item.sessionId === decision.sessionId && item.askId === decision.askId)),
        );
      }
      return { previous };
    },
    onError: (_error, _decision, context) => {
      if (context?.previous !== undefined) {
        queries.setQueryData<readonly WaitingItem[]>(keys.approvals.waiting, context.previous);
      }
    },
    onSettled: async () => {
      await queries.invalidateQueries({ queryKey: keys.approvals.all });
      await queries.invalidateQueries({ queryKey: keys.sessions.all });
      await queries.invalidateQueries({ queryKey: keys.subagents.all });
    },
  });
}

export type InboxItem = MethodResult<"approvals.inbox">["items"][number];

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
