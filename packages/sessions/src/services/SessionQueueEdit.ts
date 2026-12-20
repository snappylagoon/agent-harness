/**
 * Changing what waits in the queue: `promoteRequest`, and the edit lease (`beginQueueEdit`, `commitQueueEdit`,
 * `cancelQueueEdit`), plus `releaseExpiredLeases` for the sweep.
 *
 * **Promote** turns a queued `message` into a `steer` (`inject`) of the turn in flight, in one step. The row is **reused**: its
 * `kind` and `disposition` change and `options.promoted_at` says so; the id, the author, the text, the idempotency key and the
 * place in the queue stay. Nothing is deleted and nothing is created, so there is no instant at which the message is in
 * neither group or in both, and a retry finds the same request (it is already a queued steer: it is returned as it is). The turn
 * takes it up as it takes any steer; if the turn ends first, the drain makes it the next turn's message again.
 *
 * **Edit lease.** A person edits a queued message's text in place: `beginQueueEdit` takes the session's one lease (or renews
 * it, for the holder that shows its lease id), `commitQueueEdit` replaces the text and releases it, `cancelQueueEdit`
 * releases it. While a lease is live the drain is held (`QueueDrain.ts`), so the message cannot become a turn under the
 * editor. The lease lasts `queue.editLeaseSeconds` (120) from the clock; one past its time holds nothing and its commit is
 * refused (`queue_lease_expired`: the text is the caller's to keep). A queue that waited out an edit drains right after the
 * release, and the sweep (`releaseExpiredLeases`) drains the sessions whose lease ran out with nobody looking.
 *
 * Who may: the request's author, or whoever may administer the session (as `withdrawRequest`). Nothing here commits.
 */

import type { AiCaller } from "@agent-harness/core";
import { assertNever } from "@agent-harness/core";
import { AiMessageSchema, TextSourceKind, aiMessageText } from "@agent-harness/core";
import { expandCommandMessage } from "../Commands";
import { SessionAction } from "../Access";
import { takesSteers } from "../Coding";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { SessionEventKind } from "../Events";
import { gateUserPrompt } from "../Hooks";
import {
  DEFAULT_QUEUE_EDIT_LEASE_SECONDS,
  EDITED_AT,
  EDIT_LEASE,
  PROMOTED_AT,
  QueueEditOutcome,
  type Session,
  SessionRequestDisposition,
  SessionRequestKind,
  SessionRequestState,
  type SessionRequest,
  SessionState,
  type SessionTurn,
  SessionTurnState,
  newSessionQueueLease,
  requestPromotedAt,
} from "../records";
import { drainQueue } from "./QueueDrain";
import { LeaseKind, announce, leaseState, releaseLease } from "./QueueLeases";
import { type SessionEnv, loadSession, sessionAccess, requireState } from "./Support";
import { loadRunSettings } from "./TurnRunner";

const requestMissing = (requestId: string): SessionNotFound =>
  new SessionNotFound("request_not_found", `no request ${requestId} in this session`);

/** The session (locked) and the request (locked) the caller may change: its author, or whoever may administer the session. */
async function loadOwned(
  env: SessionEnv,
  caller: AiCaller,
  sessionId: string,
  requestId: string,
): Promise<{ readonly session: Session; readonly request: SessionRequest }> {
  const session = await loadSession(env, sessionId, caller, { lock: true, action: SessionAction.Run });
  const request = await env.uow.requests.locked(requestId);
  if (request === null || request.sessionId !== session.id) {
    throw requestMissing(requestId);
  }
  if (request.authorId !== caller.id && !(await sessionAccess(env, caller, session, SessionAction.Admin))) {
    throw requestMissing(requestId);
  }
  return { session, request };
}

/** A change of the queue is a change of the session: its `updatedAt` moves, so a `sessions.watch` listener looks again. */
async function touch(env: SessionEnv, session: Session): Promise<void> {
  session.updatedAt = env.clock.now();
  await env.uow.sessions.save(session);
}

export type PromoteRequestInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly requestId: string;
};

export type PromoteRequestOutput = {
  /** The request as it is now: a queued steer (`kind: steer`, `disposition: inject`). */
  readonly request: SessionRequest;
};

/**
 * Make a queued message a steer of the turn in flight. Refused: `request_not_queued` (it is not waiting, or is not a
 * message), `queue_locked` (it is being edited), `nothing_to_steer` (no turn is running: it will simply be the next turn),
 * `not_steerable` (the running turn's harness takes no message before it ends). A request already promoted is returned as it is.
 */
export async function promoteRequest(env: SessionEnv, input: PromoteRequestInput): Promise<PromoteRequestOutput> {
  const { session, request } = await loadOwned(env, input.caller, input.sessionId, input.requestId);
  requireState(session, [SessionState.Active, SessionState.Suspended], "take a steer");
  if (request.state === SessionRequestState.Queued && request.kind === SessionRequestKind.Steer && requestPromotedAt(request) !== null) {
    // a retry: it is a steer already
    return { request };
  }
  if (request.state !== SessionRequestState.Queued || request.kind !== SessionRequestKind.Message) {
    throw new SessionConflict("request_not_queued", `request ${request.id} is not a queued message`);
  }
  const lease = await leaseState(env, session.id);
  if (lease.kind === LeaseKind.Held && lease.lease.requestId === request.id) {
    throw new SessionConflict("queue_locked", "this message is being edited");
  }
  const turn = await env.uow.turns.current(session.id);
  if (turn === null || turn.state === SessionTurnState.Pending) {
    throw new SessionRefused("nothing_to_steer", "no turn is running: this message is sent as the next turn");
  }
  if (!takesSteers(turn.request, turn.harness)) {
    throw new SessionRefused("not_steerable", "the running turn takes no message before it ends");
  }
  request.kind = SessionRequestKind.Steer;
  request.disposition = SessionRequestDisposition.Inject;
  request.options = { ...request.options, [PROMOTED_AT]: env.clock.now().toISOString() };
  await env.uow.requests.save(request);
  await touch(env, session);
  announce(env, session.id, { kind: SessionEventKind.RequestPromoted, requestId: request.id });
  return { request };
}

export type BeginQueueEditInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly requestId: string;
  /** The lease the caller holds: shown to renew it; left out to take one. */
  readonly leaseId?: string | null;
};

export type BeginQueueEditOutput = {
  readonly leaseId: string;
  readonly expiresAt: Date;
  /** The request as it is now (its text is what the editor loads). */
  readonly request: SessionRequest;
};

async function leaseSeconds(env: SessionEnv, session: Session): Promise<number> {
  const queue = (await loadRunSettings(env, session)).config.queue ?? {};
  return queue.editLeaseSeconds || DEFAULT_QUEUE_EDIT_LEASE_SECONDS;
}

/**
 * Take the session's edit lease on a queued message, or renew it (the holder shows its `leaseId`). Refused:
 * `request_not_queued` (not waiting), `not_editable` (a steer: only a queued message is edited), `queue_locked` (another editor
 * holds the queue, or this caller has no lease id for it), `queue_lease_expired` and `queue_lease_lost` (a renewal of a lease
 * that ran out, or that is gone).
 */
export async function beginQueueEdit(env: SessionEnv, input: BeginQueueEditInput): Promise<BeginQueueEditOutput> {
  const { session, request } = await loadOwned(env, input.caller, input.sessionId, input.requestId);
  if (request.state !== SessionRequestState.Queued) {
    throw new SessionConflict("request_not_queued", `request ${request.id} is not waiting any more`);
  }
  if (request.kind !== SessionRequestKind.Message) {
    throw new SessionRefused("not_editable", "only a queued message can be edited; a steer is taken back and said again");
  }
  const now = env.clock.now();
  const expiresAt = new Date(now.getTime() + (await leaseSeconds(env, session)) * 1000);
  const state = await leaseState(env, session.id);
  const asked = input.leaseId ?? null;
  switch (state.kind) {
    case LeaseKind.Held: {
      if (asked === null || asked !== state.lease.id || state.lease.requestId !== request.id) {
        throw new SessionConflict("queue_locked", "the queue is being edited");
      }
      state.lease.expiresAt = expiresAt;
      await env.uow.queueLeases.save(state.lease);
      return { leaseId: state.lease.id, expiresAt, request };
    }
    case LeaseKind.Expired: {
      if (asked !== null) {
        throw new SessionConflict(asked === state.lease.id ? "queue_lease_expired" : "queue_lease_lost", "the edit lease ran out");
      }
      // nobody holds it any more: it is removed and a new one taken, in this step
      await releaseLease(env, state.lease, QueueEditOutcome.Expired);
      break;
    }
    case LeaseKind.None: {
      if (asked !== null) {
        throw new SessionConflict("queue_lease_lost", "that edit lease is gone");
      }
      break;
    }
    default:
      return assertNever(state, "queue lease state");
  }
  const lease = newSessionQueueLease({ sessionId: session.id, requestId: request.id, holder: input.caller.id, expiresAt });
  await env.uow.queueLeases.add(lease);
  await touch(env, session);
  announce(env, session.id, { kind: SessionEventKind.RequestEditStarted, requestId: request.id, holder: lease.holder, expiresAt });
  return { leaseId: lease.id, expiresAt, request };
}

export type CommitQueueEditInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly requestId: string;
  readonly leaseId: string;
  /** The new text. */
  readonly message: string;
};

export type CommitQueueEditOutput = {
  readonly request: SessionRequest;
  /** The `pending` turn the release let the queue start, if any: run it. */
  readonly turn: SessionTurn | null;
};

/**
 * Replace a queued message's text in place and release the lease. The request keeps its id, its place and its key; `edited_at`
 * says when. The text is checked as a send's is (not empty; the deployment's `user_prompt_submit` gate). Refused:
 * `queue_lease_lost` (no such lease), `queue_lease_expired` (it ran out: nothing is changed, the text is the caller's),
 * `request_not_queued`. A retry with the lease that did it returns the request as it is.
 */
export async function commitQueueEdit(env: SessionEnv, input: CommitQueueEditInput): Promise<CommitQueueEditOutput> {
  const { session, request } = await loadOwned(env, input.caller, input.sessionId, input.requestId);
  const state = await leaseState(env, session.id);
  switch (state.kind) {
    case LeaseKind.None: {
      if (request.options[EDIT_LEASE] === input.leaseId) {
        return { request, turn: null };
      }
      throw new SessionConflict("queue_lease_lost", "that edit lease is gone");
    }
    case LeaseKind.Expired: {
      throw new SessionConflict(
        state.lease.id === input.leaseId ? "queue_lease_expired" : "queue_lease_lost",
        "the edit lease ran out before the text was saved; keep the text and edit again",
      );
    }
    case LeaseKind.Held: {
      if (state.lease.id !== input.leaseId || state.lease.requestId !== request.id) {
        throw new SessionConflict("queue_lease_lost", "that edit lease is not yours");
      }
      break;
    }
    default:
      return assertNever(state, "queue lease state");
  }
  if (request.state !== SessionRequestState.Queued || request.kind !== SessionRequestKind.Message) {
    throw new SessionConflict("request_not_queued", `request ${request.id} is not a queued message`);
  }
  if (input.message.trim() === "") {
    throw new SessionRefused("empty_user_message", "a message cannot be empty");
  }
  // the text is replaced; what else the message carries stays: its files and the skill bodies it was sent with (the edit does not read the new text for skills again)
  // a command's two parts (the typed line, the expansion) are not kept: a message that was a command is expanded again from the new line
  const wasCommand = request.content.content.some((block) => block.kind === "text" && block.source?.kind === TextSourceKind.CommandLine);
  const kept = request.content.content.filter((block) => block.kind !== "text" || block.source?.kind === TextSourceKind.Skill);
  let content = AiMessageSchema.parse({ ...request.content, content: [{ kind: "text", text: input.message }, ...kept] });
  if (wasCommand) {
    content = (await expandCommandMessage(env, session, content, input.caller)).message;
  }
  content = await gateUserPrompt(env, session, content);
  // the lease that committed is kept on the request, so a retried commit finds its work done; a text that did not change sets no `edited_at`
  const changed = aiMessageText(content) !== aiMessageText(request.content);
  request.options = { ...request.options, [EDIT_LEASE]: input.leaseId, ...(changed ? { [EDITED_AT]: env.clock.now().toISOString() } : {}) };
  if (changed) {
    request.content = content;
  }
  await env.uow.requests.save(request);
  if (changed) {
    announce(env, session.id, { kind: SessionEventKind.RequestUpdated, requestId: request.id });
  }
  await releaseLease(env, state.lease, QueueEditOutcome.Committed);
  await touch(env, session);
  const turn = await drainQueue(env, session);
  return { request, turn };
}

export type CancelQueueEditInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly requestId: string;
  readonly leaseId: string;
};

export type CancelQueueEditOutput = {
  /** False: there was no such live lease (it ran out, or was released): nothing to do. */
  readonly released: boolean;
  /** The `pending` turn the release let the queue start, if any: run it. */
  readonly turn: SessionTurn | null;
};

/** Give an edit up: the lease is released and the queue drains. Idempotent: a lease that is gone is not an error. */
export async function cancelQueueEdit(env: SessionEnv, input: CancelQueueEditInput): Promise<CancelQueueEditOutput> {
  const { session, request } = await loadOwned(env, input.caller, input.sessionId, input.requestId);
  const state = await leaseState(env, session.id);
  if (state.kind === LeaseKind.None || state.lease.id !== input.leaseId || state.lease.requestId !== request.id) {
    return { released: false, turn: null };
  }
  await releaseLease(env, state.lease, state.kind === LeaseKind.Held ? QueueEditOutcome.Cancelled : QueueEditOutcome.Expired);
  await touch(env, session);
  return { released: true, turn: await drainQueue(env, session) };
}

export type ReleaseExpiredLeasesOutput = {
  /** The `pending` turns the sweep let queues start. */
  readonly turns: readonly SessionTurn[];
};

/** The sweep: every lease past its time is removed, and the session's queue drains (the drain meets a lease on its own, but only when something asks). */
export async function releaseExpiredLeases(env: SessionEnv, options: { readonly limit?: number } = {}): Promise<ReleaseExpiredLeasesOutput> {
  const turns: SessionTurn[] = [];
  for (const found of await env.uow.queueLeases.expired(env.clock.now(), { limit: options.limit ?? 200 })) {
    const session = await env.uow.sessions.get(found.sessionId, { lock: true });
    if (session === null) {
      await env.uow.queueLeases.delete(found.sessionId);
      continue;
    }
    // read again, under the lock: a renewal may have come first
    const state = await leaseState(env, session.id);
    if (state.kind !== LeaseKind.Expired) {
      continue;
    }
    await releaseLease(env, state.lease, QueueEditOutcome.Expired);
    const turn = await drainQueue(env, session);
    if (turn !== null) {
      turns.push(turn);
    }
  }
  return { turns };
}
