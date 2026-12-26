import { AiJobState, aiAgentResponseOutputText, jobResultText, type AiAgentResponse } from "@agent-harness/agent";
import { newId, TurnTrigger, type AiCaller } from "@agent-harness/core";
import { SessionError } from "../Errors";
import { ASSIGNMENT_FOLLOW_UP, assignmentCallOf, assignmentResultOrigin, DELEGATE_FOLLOW_UP, SessionRequestDisposition, SessionRequestKind, SessionState, SessionTurnState, TRUSTED_METADATA, sessionTurnStateTerminal, type Session, type SessionTurn } from "../records";
import { sendMessage, steerMessage, type SendMessageInput } from "./SessionQueue";
import type { SessionEnv } from "./Support";
import { turnRequestOf } from "./TurnRequest";

type Delivery =
  | { readonly how: "started"; readonly turnId: string }
  | { readonly how: "steered" | "queued"; readonly turnId: null };

export async function deliverAgentMessage(env: SessionEnv, input: SendMessageInput): Promise<Delivery> {
  const message = { ...input, idempotencyKey: input.idempotencyKey ?? `talk:${newId()}` };
  const current = await env.uow.turns.current(input.sessionId);
  const sent = current !== null && current.state !== SessionTurnState.Pending && !sessionTurnStateTerminal(current.state)
    ? await steerMessage(env, { ...message, mode: SessionRequestDisposition.Inject, noInterrupt: true })
    : await sendMessage(env, message);
  if (sent.request.kind === SessionRequestKind.Steer) return { how: "steered", turnId: null };
  return sent.turn === null ? { how: "queued", turnId: null } : { how: "started", turnId: sent.turn.id };
}

export function startAgentMessageTurn(env: SessionEnv, turnId: string | null): void {
  if (turnId === null || env.onTurnPending === null) return;
  try {
    env.onTurnPending(turnId);
  } catch (error) {
    console.warn(`turn ${turnId} (an agent message) could not be started: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export async function reportAssignmentFollowUp(env: SessionEnv, child: Session, turn: SessionTurn, response: AiAgentResponse): Promise<string | null> {
  if (child.parentSessionId === null || turn.state !== SessionTurnState.FinalAnswer) return null;
  const { caller, metadata } = turnRequestOf(turn.request);
  // The launch turn already reports through its original tool or background job.
  if (assignmentCallOf(metadata) !== undefined) return null;
  const requests = await env.uow.requests.appliedTo(child.id, turn.id);
  const followUp = requests.find((request) => (request.options[ASSIGNMENT_FOLLOW_UP] ?? request.options[DELEGATE_FOLLOW_UP]) === true);
  if (followUp === undefined) return null;
  const parent = await env.uow.sessions.get(child.parentSessionId);
  if (parent === null || (parent.state !== SessionState.Active && parent.state !== SessionState.Suspended)) return null;

  const key = assignmentReplyKey(turn.id);
  const output = aiAgentResponseOutputText(response);
  const text = jobResultText({
    id: turn.id,
    tool: child.agentRef,
    state: AiJobState.Succeeded,
    childSessionId: child.id,
    output: (env.scrubText ?? env.screen)?.(output) ?? output,
    error: null,
  });
  const sender: AiCaller = followUp.content.caller ?? caller;
  try {
    const delivery = await deliverAgentMessage(env, {
      caller: sender,
      sessionId: parent.id,
      message: text,
      idempotencyKey: key,
      externalRef: key,
      metadata: { [TRUSTED_METADATA.Trigger]: TurnTrigger.JobResult, [TRUSTED_METADATA.JobId]: turn.id },
      origin: assignmentResultOrigin(child, turn.id),
    });
    return delivery.turnId;
  } catch (error) {
    if (!(error instanceof SessionError)) throw error;
    console.warn(`follow-up ${turn.id} could not reach its parent: ${error.message}`);
    return null;
  }
}

/** Never rename this persisted namespace: replay must deduplicate replies written before the rename. */
export function assignmentReplyKey(turnId: string): string {
  return `delegate-reply:${turnId}`;
}

export { reportAssignmentFollowUp as reportDelegateFollowUp };
