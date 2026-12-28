import { aiMessageModelText, AiRole } from "@agent-harness/core";
import type { BusEvent } from "@agent-harness/event-bus";
import type { MemberOutcome } from "@agent-harness/plugin-council";
import type { HostCouncil } from "./HostCouncil";
import type { HostSecrets } from "./HostSecrets";
import { SessionTurnState, sessionTurnStateTerminal } from "@agent-harness/sessions";
import type { Session, SessionTurn } from "@agent-harness/sessions";
import type { SessionEnv } from "@agent-harness/sessions/services";

import type { IHost } from "./Host";

const MEMBER_CALL = /^(.+):member:(\d+)$/;
const MAX_HOPS = 4;
const FAILED_REASON = "The member could not reply.";

export type MemberRef = { readonly runId: string; readonly index: number; readonly originSessionId: string; readonly childSessionId: string; readonly turnId: string | null };

/** A member's own session is a child session whose call is `<run>:member:<index>`; the run lives in the root session above it. */
export async function memberOf(env: SessionEnv, session: Session): Promise<MemberRef | null> {
  const call = session.parentCallId === null ? null : MEMBER_CALL.exec(session.parentCallId);
  if (call === null || session.parentSessionId === null) return null;
  let root: Session = session;
  for (let hop = 0; hop < MAX_HOPS && root.parentSessionId !== null; hop += 1) {
    const parent = await env.uow.sessions.get(root.parentSessionId);
    if (parent === null) return null;
    root = parent;
  }
  return { runId: call[1]!, index: Number(call[2]), originSessionId: root.id, childSessionId: session.id, turnId: session.parentTurnId };
}

/** What the member's session says now: a turn is still going, or its latest turn ended. */
export async function outcomeOf(env: SessionEnv, session: Session, turn: SessionTurn, council: Pick<HostCouncil, "memberStatus">, secrets: Pick<HostSecrets, "scrub">): Promise<MemberOutcome> {
  if (!sessionTurnStateTerminal(turn.state)) return { kind: "working" };
  switch (turn.state) {
    case SessionTurnState.FinalAnswer: {
      const stored = await env.uow.messages.ofTurns([turn.id]);
      const text = [...stored].reverse().map((row) => row.message).find((message) => message.role === AiRole.ASSISTANT && aiMessageModelText(message).trim() !== "");
      if (text === undefined) return { kind: "settled", result: { status: council.memberStatus.Failed, reason: FAILED_REASON } };
      return {
        kind: "settled",
        result: {
          status: council.memberStatus.Completed,
          reply: {
            text: secrets.scrub(aiMessageModelText(text)).text,
            childSessionId: session.id,
            ...(turn.model === null ? {} : { model: turn.model }),
            totalTokens: turn.inputTokens + turn.outputTokens,
            elapsedMs: turn.durationMs,
            ...(turn.endedAt === null ? {} : { endedAt: turn.endedAt.toISOString() }),
            ...(turn.costUsd === null ? {} : { costUsd: Number(turn.costUsd) }),
          },
        },
      };
    }
    case SessionTurnState.Canceled:
      return { kind: "settled", result: { status: council.memberStatus.Canceled } };
    case SessionTurnState.TimedOut:
      return { kind: "settled", result: { status: council.memberStatus.TimedOut } };
    default:
      return { kind: "settled", result: { status: council.memberStatus.Failed, reason: FAILED_REASON } };
  }
}

/** A turn event of a member's session: tell the join, with the chair turn the member session belongs to, so an event of an older join is stale and ignored. A member that failed and is run again is working again. */
export async function reconcileMemberOf(host: IHost, event: BusEvent): Promise<void> {
  const sessionId = event.subject ?? (typeof event.data["session_id"] === "string" ? event.data["session_id"] : null);
  const runner = host.kernel.root.get("councilConversation")?.runner;
  if (sessionId === null || runner === undefined) return;
  const found = await host.withReadEnv(async (env) => {
    const session = await env.uow.sessions.get(sessionId);
    if (session === null || session.tenant !== host.tenant) return null;
    const member = await memberOf(env, session);
    if (member === null || session.activeTimelineId === null) return null;
    const [turn] = await env.uow.turns.tailOfTimeline(session.activeTimelineId, 1);
    return turn === undefined ? null : { member, outcome: await outcomeOf(env, session, turn, host.council, host.secrets) };
  }, "council.member.outcome");
  if (found === null) return;
  await runner.reconcileMember({ sessionId: found.member.originSessionId, runId: found.member.runId, index: found.member.index, outcome: found.outcome, ...(found.member.turnId === null ? {} : { turnId: found.member.turnId }) });
}
