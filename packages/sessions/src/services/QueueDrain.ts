/**
 * Draining the queue: the queued requests of a session become a turn, in order, at the boundary.
 *
 * A session runs one turn at a time, and what arrives meanwhile is queued (`SessionQueue.ts`). This is how the queue ends,
 * whatever way a turn ended: `drainQueue` takes what is waiting and starts **one** turn for it, `pending`, for a worker to
 * claim (or the host that just finished a turn to run). It is called in the transaction that ends a turn, so no message can
 * slip in front of the next one, and by `sendMessage` when the session is free.
 *
 * - **Only a free session drains.** A turn that is running, waiting for a person (`suspended`), or already pending holds the
 *   session: the queue waits with it. A turn that *suspends* is not an end, so it does not drain; the turn that resumes
 *   drains when it ends.
 * - **Consecutive messages of one author become one turn**, one `AiMessage` with the blocks of each, unless
 *   `queue.coalesce` is off. The earlier requests are `coalesced`, pointing at the survivor (the last); an author change
 *   stops the run, because two people talking to one session are two intents, not one paragraph. So does a change of
 *   timeline, and a request that carries the client's id for its turn (`external_ref`): it is that turn, and no other
 *   request's.
 * - **An edit lease holds the queue.** While a person edits a queued message (`SessionQueueEdit.ts`) nothing drains; the queue
 *   resumes when the lease is committed, cancelled or past its time (an expired one is removed by the drain that meets it).
 * - **A request goes on the timeline it names** (`timelineId`), else on the session's active one, and carries the client's
 *   agent, record, id and trace to its turn, as `startTurn` would.
 * - **Expiry is a state.** A request past its `expiresAt` is `expired` when a drain meets it, never applied; the host is
 *   told (`SessionEnv.onRequestExpired`), in the drain's transaction.
 * - **A request that cannot run does not hold the queue.** A session at its turn limit refuses the turn: the requests it
 *   was for are `dropped` with the reason, and are never silently lost. (`sendMessage` is strict: the sender is refused at
 *   once, and nothing is queued.)
 * - **A steer that finds no turn running is a message.** Its `disposition` only means something to a turn in flight. Unless
 *   it was sent `when_idle="refuse"` (`options`): then a steer its turn ended before applying is `dropped`
 *   (`not_applied`), never a turn.
 *
 * A request's `options` keep the Python keys (`external_ref`, `client_data`, `when_idle`): they are stored data, read by
 * whichever process drains the queue.
 */

import { AiAgentConfigSchema } from "@agent-harness/agent/records/AgentConfig";
import { assertNever } from "@agent-harness/core";
import { type AiCaller, AiCallerKind } from "@agent-harness/core/Caller";
import { newId } from "@agent-harness/core/Ids";
import { type AiMessage, AiMessageSchema, AiRole } from "@agent-harness/core/Messages";
import { SessionRefused } from "../Errors";
import {
  QueueEditOutcome,
  RequestEventKind,
  type SessionRequest,
  SessionRequestKind,
  SessionRequestState,
  type Session,
  type SessionTurn,
  SessionState,
} from "../records";
import { AgentSpecSchema } from "../Spec";
import { LeaseKind, leaseState, releaseLease } from "./QueueLeases";
import type { SessionEnv } from "./Support";
import { createTurn, loadRunSettings, newTurnRequest } from "./TurnRunner";
import type { SkillLoad } from "./TurnStart";
import { actorOfCaller } from "./TurnStart";

/** One message for consecutive requests of one author: the blocks of each, in order. A single request is its own message. */
export function merged(group: readonly SessionRequest[]): AiMessage {
  const first = (group[0] as SessionRequest).content;
  if (group.length === 1) {
    return first;
  }
  const blocks = group.flatMap((request) => [...request.content.content]);
  return AiMessageSchema.parse({ id: newId(), role: AiRole.USER, content: blocks, caller: first.caller });
}

/** Start a turn for what is queued, if the session is free: the new `pending` turn, or null. Does not commit. */
export async function drainQueue(
  env: SessionEnv,
  session: Session,
  options: { readonly strict?: boolean } = {},
): Promise<SessionTurn | null> {
  const strict = options.strict ?? false;
  const uow = env.uow;
  if (
    session.state !== SessionState.Active ||
    (await uow.turns.inFlight(session.id))
  ) {
    return null;
  }
  // a person editing a queued message holds the queue: no turn starts until the lease ends (or runs out)
  const lease = await leaseState(env, session.id);
  switch (lease.kind) {
    case LeaseKind.Held:
      return null;
    case LeaseKind.Expired:
      await releaseLease(env, lease.lease, QueueEditOutcome.Expired);
      break;
    case LeaseKind.None:
      break;
    default:
      return assertNever(lease, "queue lease state");
  }
  const now = env.clock.now();
  const live: SessionRequest[] = [];
  for (const request of await uow.requests.queued(session.id)) {
    if (request.expiresAt !== null && request.expiresAt.getTime() <= now.getTime()) {
      if (!(await uow.requests.move(request, RequestEventKind.Expire))) {
        // withdrawn or applied meanwhile: it is no longer the queue's
        continue;
      }
      if (env.onRequestExpired !== null) {
        // the host announces it, in this transaction
        await env.onRequestExpired(session, request);
      }
    } else if (request.kind === SessionRequestKind.Steer && request.options["when_idle"] === "refuse") {
      // its turn ended before applying it (the loop said so: `control.rejected`), and it is no next turn's message
      request.reason = "not_applied";
      if (!(await uow.requests.move(request, RequestEventKind.Drop))) {
        continue;
      }
    } else {
      live.push(request);
    }
  }
  const first = live[0];
  if (first === undefined) {
    return null;
  }
  const settings = await loadRunSettings(env, session);
  const group: SessionRequest[] = [first];
  if (settings.config.queue?.coalesce !== false && !first.options["external_ref"]) {
    for (const request of live.slice(1)) {
      if (request.authorId !== first.authorId || request.authorKind !== first.authorKind) {
        // two authors are two intents
        break;
      }
      if (request.timelineId !== first.timelineId || request.options["external_ref"]) {
        // another thread, or a client's own turn: never one paragraph with this
        break;
      }
      group.push(request);
    }
  }
  const survivor = group[group.length - 1] as SessionRequest;
  const given = first.options;
  // the caller the message carries, whole: one rebuilt from the author's id and kind alone drops its name, and the loop
  // then refuses the turn (`caller_mismatch`: a message and its request with two different callers)
  const caller: AiCaller = first.content.caller ?? {
    id: first.authorId,
    name: null,
    kind: first.authorKind === AiCallerKind.Service ? AiCallerKind.Service : AiCallerKind.User,
  };
  const clientData = given["client_data"] as Record<string, unknown> | undefined;
  const asked = newTurnRequest({
    caller,
    message: merged(group),
    settings: given["settings"] ? AiAgentConfigSchema.parse(given["settings"]) : null,
    instructions: (given["instructions"] as string | null | undefined) ?? null,
    stream: (given["stream"] as boolean | undefined) ?? true,
    metadata: { ...((given["metadata"] as Record<string, string> | null | undefined) ?? {}) },
    agent: given["agent"] ? AgentSpecSchema.parse(given["agent"]) : null,
    traceparent: (given["traceparent"] as string | null | undefined) ?? null,
    clientData: clientData ? { ...clientData } : {},
  });
  const wanted = first.timelineId ?? session.activeTimelineId;
  const timeline = wanted !== null ? await uow.timelines.get(wanted) : null;
  if (timeline === null || timeline.sessionId !== session.id) {
    throw new SessionRefused("timeline_not_found", "the queue's request names no timeline of this session to run on");
  }
  let turn: SessionTurn;
  try {
    turn = await createTurn(env, session, timeline, asked, {
      externalRef: (given["external_ref"] as string | null | undefined) ?? null,
      skillLoad: skillLoadOf(group),
      // the message's author started it: `turn.started` says who
      starter: actorOfCaller(caller),
    });
  } catch (error) {
    if (!(error instanceof SessionRefused)) {
      throw error;
    }
    if (strict) {
      throw error;
    }
    for (const request of group) {
      // it cannot run, and it must not hold the queue: it is told why, not forgotten
      request.reason = error.code;
      await uow.requests.move(request, RequestEventKind.Drop);
    }
    return null;
  }
  for (const request of group.slice(0, -1)) {
    request.coalescedIntoId = survivor.id;
    request.appliedToTurnId = turn.id;
    request.appliedAt = now;
    await uow.requests.move(request, RequestEventKind.Coalesce);
  }
  survivor.appliedToTurnId = turn.id;
  survivor.appliedAt = now;
  await uow.requests.move(survivor, RequestEventKind.Apply);
  return turn;
}

/** What the group's requests loaded and could not load, each skill once (the requests of a group are one paragraph). */
function skillLoadOf(group: readonly SessionRequest[]): SkillLoad {
  const skills: { name: string; size: number }[] = [];
  const unresolved: string[] = [];
  for (const request of group) {
    for (const one of (request.options["skills_loaded"] as { name: string; size: number }[] | undefined) ?? []) {
      if (!skills.some((seen) => seen.name === one.name)) {
        skills.push(one);
      }
    }
    for (const name of (request.options["unresolved"] as string[] | undefined) ?? []) {
      if (!unresolved.includes(name)) {
        unresolved.push(name);
      }
    }
  }
  return { skills, unresolved };
}

/** Forget everything that is waiting: each request is `dropped`, with the reason. Does not commit. */
export async function dropQueue(env: SessionEnv, sessionId: string, reason: string): Promise<number> {
  let dropped = 0;
  for (const request of await env.uow.requests.queued(sessionId)) {
    request.reason = reason;
    if (await env.uow.requests.move(request, RequestEventKind.Drop)) {
      dropped += 1;
    }
  }
  return dropped;
}

/**
 * A turn ended (any way but suspending): the next one, from the queue, if anything waits. Does not commit: it is part of
 * the transaction that wrote the end. A failure to start the next turn is never the ended turn's: it is logged by the
 * caller.
 */
export async function afterTurnEnded(env: SessionEnv, sessionId: string): Promise<SessionTurn | null> {
  // a message arriving now waits for this, and finds the turn
  const session = await env.uow.sessions.get(sessionId, { lock: true });
  if (session === null) {
    return null;
  }
  return await drainQueue(env, session);
}
