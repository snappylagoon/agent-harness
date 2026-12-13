import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { WireErrorCode, isAgentError } from "@agent-harness/client-sdk";
import type { AgentClient, MethodResult } from "@agent-harness/client-sdk";

import { keys } from "../../client/Query";
import { useClient } from "../../client/ClientProvider";

// Approvals are read and answered in the chat (inline) and by the shell (the waiting count), so the logic lives here once.

export type WaitingItem = MethodResult<"approvals.waiting">["items"][number];
export type AnswerDuration = "once" | "turn" | "session";

export type Decision = {
  readonly sessionId: string;
  readonly askId: string;
  /** Required for an approval; a question is answered with `replies`. */
  readonly approved?: boolean;
  readonly duration?: AnswerDuration;
  readonly reason?: string;
  /** The answers to a question ask, one per question answered. */
  readonly replies?: readonly { readonly questionId: string; readonly chosen: readonly string[]; readonly custom?: string }[];
  /** Set when the ask belongs to a turn of this session: used if `approvals.answer` does not know the ask. */
  readonly turnId?: string;
};

/** Answer an ask through `approvals.answer`; an ask that call does not know (`ask_not_found`) and that is a turn's own is answered with `turns.answer`. */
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

/** Every turn waiting on a person, oldest first. Not polled: `approval.asked` and `approval.settled` on the bus invalidate it (`useBusInvalidation`). */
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
    onSettled: async () => {
      await queries.invalidateQueries({ queryKey: keys.approvals.all });
      await queries.invalidateQueries({ queryKey: keys.sessions.all });
    },
  });
}
