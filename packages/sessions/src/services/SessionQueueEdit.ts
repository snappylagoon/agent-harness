
import type { AiCaller } from "@agent-harness/core";
import { assertNever } from "@agent-harness/core";
import { AiMessageSchema, TextSourceKind, aiMessageText } from "@agent-harness/core";
import { SessionAction } from "../Access";
import { SteerDelivery, steerCapability } from "../Coding";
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
  TurnActionKind,
  newSessionQueueLease,
  newSessionTurnAction,
  requestHasUnresolvedAttempt,
  requestOriginOf,
  requestPromotedAt,
} from "../records";
import { drainQueue } from "./QueueDrain";
import { LeaseKind, announce, leaseState, releaseLease } from "./QueueLeases";
import { type SessionEnv, loadSession, sessionAccess, requireState, wakeTurnAfterCommit } from "./Support";
import { loadRunSettings } from "./TurnRunner";
import { actorOfCaller } from "./TurnStart";

const requestMissing = (requestId: string): SessionNotFound =>
  new SessionNotFound("request_not_found", `no request ${requestId} in this session`);

const deliveryPending = (request: SessionRequest): SessionConflict =>
  new SessionConflict("delivery_pending", `request ${request.id} has an unresolved delivery attempt; resolve it before changing it`);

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
  readonly request: SessionRequest;
};

export async function promoteRequest(env: SessionEnv, input: PromoteRequestInput): Promise<PromoteRequestOutput> {
  const { session, request } = await loadOwned(env, input.caller, input.sessionId, input.requestId);
  requireState(session, [SessionState.Active, SessionState.Suspended], "take a steer");
  if (requestOriginOf(request.options) !== null) {
    throw new SessionRefused("not_user_request", `request ${request.id} is an automatic update and cannot be steered by hand`);
  }
  if (request.state === SessionRequestState.Queued && request.kind === SessionRequestKind.Steer && requestPromotedAt(request) !== null) {
    return { request };
  }
  if (request.state !== SessionRequestState.Queued || request.kind !== SessionRequestKind.Message) {
    throw new SessionConflict("request_not_queued", `request ${request.id} is not a queued message`);
  }
  if (requestHasUnresolvedAttempt(request)) {
    throw deliveryPending(request);
  }
  const lease = await leaseState(env, session.id);
  if (lease.kind === LeaseKind.Held && lease.lease.requestId === request.id) {
    throw new SessionConflict("queue_locked", "this message is being edited");
  }
  const turn = await env.uow.turns.current(session.id);
  if (turn === null || turn.state === SessionTurnState.Pending) {
    throw new SessionRefused("nothing_to_steer", "no turn is running: this message is sent as the next turn");
  }
  if (steerCapability(turn.request, turn.harness).kind !== SteerDelivery.Live) {
    throw new SessionRefused("not_steerable", "the running turn takes no message before it ends");
  }
  request.kind = SessionRequestKind.Steer;
  request.disposition = SessionRequestDisposition.Inject;
  request.options = { ...request.options, [PROMOTED_AT]: env.clock.now().toISOString() };
  await env.uow.requests.save(request);
  const steerer = actorOfCaller(input.caller);
  await env.uow.turnActions.append(
    newSessionTurnAction({ sessionId: session.id, turnId: turn.id, requestId: request.id, kind: TurnActionKind.Steer, actorId: steerer.id, actorKind: steerer.kind }),
  );
  await touch(env, session);
  wakeTurnAfterCommit(env, turn.id);
  announce(env, session.id, { kind: SessionEventKind.RequestPromoted, requestId: request.id });
  return { request };
}

export type MoveQueuedInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly requestId: string;
  readonly beforeRequestId: string | null;
};

export type MoveQueuedOutput = {
  readonly moved: boolean;
};

export async function moveQueued(env: SessionEnv, input: MoveQueuedInput): Promise<MoveQueuedOutput> {
  const { session, request } = await loadOwned(env, input.caller, input.sessionId, input.requestId);
  if (requestOriginOf(request.options) !== null) {
    throw new SessionRefused("not_user_request", `request ${request.id} is an automatic update and cannot be moved`);
  }
  if (request.state !== SessionRequestState.Queued || request.kind !== SessionRequestKind.Message) {
    throw new SessionConflict("request_not_queued", `request ${request.id} is not a queued message`);
  }
  if (requestHasUnresolvedAttempt(request)) {
    throw deliveryPending(request);
  }
  if ((await leaseState(env, session.id)).kind === LeaseKind.Held) {
    throw new SessionConflict("queue_locked", "a message is being edited: save or cancel the edit first");
  }
  if (input.beforeRequestId === request.id) {
    return { moved: false };
  }
  const queued = await env.uow.requests.queued(session.id);
  const before = input.beforeRequestId === null ? null : queued.find((one) => one.id === input.beforeRequestId);
  if (before !== undefined && before !== null && requestOriginOf(before.options) !== null) {
    throw new SessionRefused("not_user_request", `request ${input.beforeRequestId} is an automatic update and cannot be moved`);
  }
  const messages = queued.filter((one) => one.kind === SessionRequestKind.Message && requestOriginOf(one.options) === null);
  const rest = messages.filter((one) => one.id !== request.id);
  const at = input.beforeRequestId === null ? rest.length : rest.findIndex((one) => one.id === input.beforeRequestId);
  if (at < 0) {
    throw new SessionConflict("request_not_queued", `request ${input.beforeRequestId} is not a queued message`);
  }
  const order = [...rest.slice(0, at), request, ...rest.slice(at)];
  if (order.every((one, index) => one.id === messages[index]?.id)) {
    return { moved: false };
  }
  const seats = messages.map((one) => one.seq);
  await env.uow.requests.resequence(request, order.map((one, index) => ({ id: one.id, seq: seats[index]! })));
  await touch(env, session);
  return { moved: true };
}

export type BeginQueueEditInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly requestId: string;
  readonly leaseId?: string | null;
};

export type BeginQueueEditOutput = {
  readonly leaseId: string;
  readonly expiresAt: Date;
  readonly request: SessionRequest;
};

async function leaseSeconds(env: SessionEnv, session: Session): Promise<number> {
  const queue = (await loadRunSettings(env, session)).config.queue ?? {};
  return queue.editLeaseSeconds || DEFAULT_QUEUE_EDIT_LEASE_SECONDS;
}

export async function beginQueueEdit(env: SessionEnv, input: BeginQueueEditInput): Promise<BeginQueueEditOutput> {
  const { session, request } = await loadOwned(env, input.caller, input.sessionId, input.requestId);
  if (requestOriginOf(request.options) !== null) {
    throw new SessionRefused("not_user_request", `request ${request.id} is an automatic update and cannot be edited`);
  }
  if (request.state !== SessionRequestState.Queued) {
    throw new SessionConflict("request_not_queued", `request ${request.id} is not waiting any more`);
  }
  if (request.kind !== SessionRequestKind.Message) {
    throw new SessionRefused("not_editable", "only a queued message can be edited; a steer is taken back and said again");
  }
  if (requestHasUnresolvedAttempt(request)) {
    throw deliveryPending(request);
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
  readonly message: string;
};

export type CommitQueueEditOutput = {
  readonly request: SessionRequest;
  readonly turn: SessionTurn | null;
};

export async function commitQueueEdit(env: SessionEnv, input: CommitQueueEditInput): Promise<CommitQueueEditOutput> {
  const { session, request } = await loadOwned(env, input.caller, input.sessionId, input.requestId);
  if (requestOriginOf(request.options) !== null) {
    throw new SessionRefused("not_user_request", `request ${request.id} is an automatic update and cannot be edited`);
  }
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
  if (requestHasUnresolvedAttempt(request)) {
    throw deliveryPending(request);
  }
  if (input.message.trim() === "") {
    throw new SessionRefused("empty_user_message", "a message cannot be empty");
  }
  const kept = request.content.content.filter(
    (block) => block.kind !== "text" || block.source?.kind === TextSourceKind.Prompt || block.source?.kind === TextSourceKind.Skill,
  );
  let content = AiMessageSchema.parse({ ...request.content, content: [{ kind: "text", text: input.message }, ...kept] });
  content = await gateUserPrompt(env, session, content);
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
  readonly released: boolean;
  readonly turn: SessionTurn | null;
};

export async function cancelQueueEdit(env: SessionEnv, input: CancelQueueEditInput): Promise<CancelQueueEditOutput> {
  const { session, request } = await loadOwned(env, input.caller, input.sessionId, input.requestId);
  if (requestOriginOf(request.options) !== null) {
    throw new SessionRefused("not_user_request", `request ${request.id} is an automatic update and cannot be edited`);
  }
  const state = await leaseState(env, session.id);
  if (state.kind === LeaseKind.None || state.lease.id !== input.leaseId || state.lease.requestId !== request.id) {
    return { released: false, turn: null };
  }
  await releaseLease(env, state.lease, state.kind === LeaseKind.Held ? QueueEditOutcome.Cancelled : QueueEditOutcome.Expired);
  await touch(env, session);
  return { released: true, turn: await drainQueue(env, session) };
}

export type ReleaseExpiredLeasesOutput = {
  readonly turns: readonly SessionTurn[];
};

export async function releaseExpiredLeases(env: SessionEnv, options: { readonly limit?: number } = {}): Promise<ReleaseExpiredLeasesOutput> {
  const turns: SessionTurn[] = [];
  for (const found of await env.uow.queueLeases.expired(env.clock.now(), { limit: options.limit ?? 200 })) {
    const session = await env.uow.sessions.get(found.sessionId, { lock: true });
    if (session === null) {
      await env.uow.queueLeases.delete(found.sessionId);
      continue;
    }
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
