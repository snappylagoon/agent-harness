
import type { AiAgentConfig } from "@agent-harness/agent/records/AgentConfig";
import { type AiRedirect } from "@agent-harness/agent/records/Suspension";
import type { AiCaller } from "@agent-harness/core/Authoring";
import { CONTEXT_REFERENCE_KINDS, ContextReferenceKind } from "@agent-harness/core";
import { newId } from "@agent-harness/core/Authoring";
import { jsonCopy } from "@agent-harness/core/JsonCopy";
import { type AiContextReference, type AiMessage, AiRole, aiMessageFromText, aiMessageText, aiMessageWithCaller, aiMessageWithId, aiMessageWithReferences } from "@agent-harness/core/Messages";
import { SessionAction } from "../Access";
import { SteerDelivery, steerCapability } from "../Coding";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { emitPromptExpansion, emitSkillExpansion, expandPromptMessage, expandSkillMessage } from "../Commands";
import type { PromptExpansionNote, SkillExpansionNote } from "../Commands";
import { gateUserPrompt } from "../Hooks";
import {
  DEFAULT_QUEUE_DEPTH,
  DEFAULT_QUEUE_TTL_SECONDS,
  ASSIGNMENT_FOLLOW_UP,
  DELEGATE_FOLLOW_UP,
  TRUSTED_ORIGIN,
  originOption,
  type RequestOrigin,
  STEER_NO_INTERRUPT,
  type QueueLeaseView,
  type Session,
  RequestEventKind,
  SessionMoveKind,
  SessionRequestDisposition,
  SessionRequestKind,
  SessionRequestState,
  type SessionRequest,
  SessionState,
  requestOriginOf,
  type SessionTurn,
  SessionTurnState,
  TurnActionKind,
  requestHasUnresolvedAttempt,
  requestTakenBy,
  newSessionTurnAction,
  newSessionRequest,
  sessionTurnStateSuspended,
  sessionTurnStateTerminal,
} from "../records";
import type { AgentSpec } from "../Spec";
import { agentSpecDump } from "../Spec";
import { drainQueue } from "./QueueDrain";
import { requireTaskFolder } from "./TaskFolderGuard";
import { LeaseKind, leaseState } from "./QueueLeases";
import { type SessionEnv, loadSession, sessionAccess, requireState, timelineOf, wakeTurnAfterCommit } from "./Support";
import { loadRunSettings } from "./TurnRunner";
import { actorOfCaller } from "./TurnStart";

export type QueueWaitingOn = {
  readonly turnId: string | null;
  readonly state: string | null;
  readonly since: Date | null;
  readonly queueDepth: number;
};

export type SendMessageInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly message: string | AiMessage;
  readonly idempotencyKey?: string | null;
  readonly expiresInSeconds?: number | null;
  readonly settings?: AiAgentConfig | null;
  readonly instructions?: string | null;
  readonly stream?: boolean;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly timelineId?: string | null;
  readonly agent?: AgentSpec | null;
  readonly clientData?: Readonly<Record<string, unknown>>;
  readonly externalRef?: string | null;
  readonly assignmentFollowUp?: true;
  /** @deprecated Use assignmentFollowUp. */
  readonly delegateFollowUp?: true;
  readonly noInterrupt?: true;
  readonly traceparent?: string | null;
  readonly expandMentions?: boolean;
  readonly references?: readonly { readonly kind: string; readonly id: string; readonly label?: string }[];
  /** Host-authored queue update. Internal callers only; the client host methods never forward it. */
  readonly origin?: RequestOrigin | null;
};

export type IgnoredReference = { readonly kind: string; readonly id: string };

export type SendMessageOutput = {
  readonly request: SessionRequest;
  readonly turn: SessionTurn | null;
  readonly queued: boolean;
  readonly waitingOn: QueueWaitingOn | null;
  readonly created: boolean;
  readonly ignoredReferences: readonly IgnoredReference[];
};

async function waitingOn(env: SessionEnv, sessionId: string): Promise<QueueWaitingOn> {
  const turn = await env.uow.turns.current(sessionId);
  return {
    turnId: turn !== null ? turn.id : null,
    state: turn !== null ? turn.state : null,
    since: turn !== null ? (turn.suspendedAt ?? turn.startedAt) : null,
    queueDepth: await env.uow.requests.depth(sessionId),
  };
}

async function outputOf(env: SessionEnv, given: SessionRequest, created: boolean): Promise<SendMessageOutput> {
  const request = (await env.uow.requests.get(given.id)) ?? given;
  const turn = request.appliedToTurnId !== null ? await env.uow.turns.get(request.appliedToTurnId) : null;
  const queued = request.state === SessionRequestState.Queued;
  return {
    request,
    turn,
    queued,
    waitingOn: queued ? await waitingOn(env, request.sessionId) : null,
    created,
    ignoredReferences: (request.options["ignored_references"] as IgnoredReference[] | undefined) ?? [],
  };
}

async function requestFor(
  env: SessionEnv,
  session: Session,
  input: SendMessageInput,
  options: {
    readonly kind: SessionRequestKind;
    readonly disposition: SessionRequestDisposition;
    readonly reason?: string | null;
    readonly busy: boolean;
    readonly whenIdle?: string;
  },
): Promise<SessionRequest> {
  const uow = env.uow;
  const queue = (await loadRunSettings(env, session)).config.queue ?? {};
  const depth = await uow.requests.depth(session.id);
  const limit = queue.maxDepth || DEFAULT_QUEUE_DEPTH;
  const person = input.origin === undefined || input.origin === null;
  if (person && options.busy && depth >= limit) {
    throw new SessionRefused("queue_full", `${depth} messages are already waiting on this session (the limit is ${limit})`);
  }
  const now = env.clock.now();
  const ttlSeconds = input.expiresInSeconds || queue.ttlSeconds || DEFAULT_QUEUE_TTL_SECONDS;
  let content =
    typeof input.message === "string" ? aiMessageFromText(AiRole.USER, input.message, { id: newId() }) : input.message;
  if (content.role !== AiRole.USER) {
    throw new SessionRefused("not_a_user_message", "a message sent to a session is a user message");
  }
  content = content.caller === null ? aiMessageWithCaller(content, input.caller) : content;
  content = content.id !== null ? content : aiMessageWithId(content, newId());
  let promptNotes: readonly PromptExpansionNote[] = [];
  let unresolvedPrompts: readonly string[] = [];
  let mentioned: readonly SkillExpansionNote[] = [];
  let unresolved: readonly string[] = [];
  const references = input.references ?? [];
  const known: ReadonlySet<string> = new Set(CONTEXT_REFERENCE_KINDS);
  const ignored: IgnoredReference[] = references.filter((one) => !known.has(one.kind)).map((one) => ({ kind: one.kind, id: one.id }));
  const validRefs: AiContextReference[] = references
    .filter((one): one is { readonly kind: ContextReferenceKind; readonly id: string; readonly label?: string } => known.has(one.kind) && one.id.length > 0)
    .map((one) => ({ kind: one.kind, id: one.id, ...(one.label === undefined ? {} : { label: one.label }) }));
  const typedPrompts = validRefs.filter((one) => one.kind === ContextReferenceKind.Prompt).map((one) => one.id);
  const typedSkills = validRefs.filter((one) => one.kind === ContextReferenceKind.Skill).map((one) => one.id);
  const typed = aiMessageText(content);
  const reads = input.expandMentions === true;
  if (reads || typedPrompts.length > 0) {
    const prompts = await expandPromptMessage(env, session, content, reads ? typed : "", typedPrompts);
    content = prompts.message;
    promptNotes = prompts.notes;
    unresolvedPrompts = prompts.unresolved;
  }
  if (reads || typedSkills.length > 0) {
    const skills = expandSkillMessage(env, content, reads ? typed : "", session.id, typedSkills);
    content = skills.message;
    mentioned = skills.notes;
    unresolved = skills.unresolved;
  }
  const canonicalRefs: AiContextReference[] = [...validRefs];
  for (const note of promptNotes) {
    if (!canonicalRefs.some((one) => one.kind === ContextReferenceKind.Prompt && one.id === note.name)) {
      canonicalRefs.push({ kind: ContextReferenceKind.Prompt, id: note.name, label: note.name });
    }
  }
  for (const note of mentioned) {
    if (!canonicalRefs.some((one) => one.kind === ContextReferenceKind.Skill && one.id === note.name)) {
      canonicalRefs.push({ kind: ContextReferenceKind.Skill, id: note.name, label: note.name });
    }
  }
  if (canonicalRefs.length > 0) {
    content = aiMessageWithReferences(content, canonicalRefs);
  }
  content = await gateUserPrompt(env, session, content);
  for (const note of promptNotes) {
    emitPromptExpansion(env, session, note);
  }
  for (const note of mentioned) {
    emitSkillExpansion(env, session, note);
  }
  const stored: Record<string, unknown> = {
    settings: input.settings !== undefined && input.settings !== null ? jsonCopy(input.settings) : null,
    instructions: input.instructions ?? null,
    stream: input.stream ?? true,
    metadata: { ...(input.metadata ?? {}) },
  };
  if (input.timelineId !== undefined && input.timelineId !== null) {
    await timelineOf(env, session, input.timelineId);
  }
  const whenIdle = options.whenIdle ?? "next_turn";
  const extras: readonly (readonly [string, unknown])[] = [
    ["agent", input.agent !== undefined && input.agent !== null ? agentSpecDump(input.agent) : null],
    ["client_data", Object.keys(input.clientData ?? {}).length > 0 ? { ...input.clientData } : null],
    ["external_ref", input.externalRef ?? null],
    [ASSIGNMENT_FOLLOW_UP, input.assignmentFollowUp ?? input.delegateFollowUp ?? null],
    [DELEGATE_FOLLOW_UP, input.assignmentFollowUp ?? input.delegateFollowUp ?? null],
    [STEER_NO_INTERRUPT, input.noInterrupt ?? null],
    ["traceparent", input.traceparent ?? null],
    ["references", canonicalRefs.length > 0 ? canonicalRefs.map((one) => ({ ...one })) : null],
    ["ignored_references", ignored.length > 0 ? ignored : null],
    ["prompts_loaded", promptNotes.length > 0 ? promptNotes.map((one) => ({ ...one })) : null],
    ["unresolved_prompts", unresolvedPrompts.length > 0 ? [...unresolvedPrompts] : null],
    ["skills_loaded", mentioned.length > 0 ? mentioned.map((one) => ({ ...one })) : null],
    ["unresolved", unresolved.length > 0 ? [...unresolved] : null],
    ["when_idle", whenIdle !== "next_turn" ? whenIdle : null],
    [TRUSTED_ORIGIN, input.origin === undefined || input.origin === null ? null : originOption(input.origin)],
  ];
  for (const [key, value] of extras) {
    if (value !== null) {
      stored[key] = value;
    }
  }
  const request = newSessionRequest({
    sessionId: session.id,
    seq: await uow.requests.nextSeq(session.id),
    content,
    authorId: input.caller.id,
    authorKind: input.caller.kind,
    kind: options.kind,
    disposition: options.disposition,
    options: stored,
    reason: options.reason ?? null,
    idempotencyKey: input.idempotencyKey ?? null,
    timelineId: input.timelineId ?? null,
    expiresAt: new Date(now.getTime() + ttlSeconds * 1000),
  });
  await uow.requests.add(request);
  return request;
}

export async function sendMessage(env: SessionEnv, input: SendMessageInput): Promise<SendMessageOutput> {
  const uow = env.uow;
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
  requireState(session, [SessionState.Active, SessionState.Suspended], "take a message");
  await requireTaskFolder(env, session);
  if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
    const seen = await uow.requests.byKey(session.id, input.idempotencyKey);
    if (seen !== null) {
      return await outputOf(env, seen, false);
    }
  }
  const busy = session.state === SessionState.Suspended || (await uow.turns.current(session.id)) !== null;
  const request = await requestFor(env, session, input, {
    kind: SessionRequestKind.Message,
    disposition: SessionRequestDisposition.NextTurn,
    busy,
  });
  await drainQueue(env, session, { strict: true });
  return await outputOf(env, request, true);
}

export type SteerInput = SendMessageInput & {
  readonly mode?: SessionRequestDisposition;
  readonly reason?: string | null;
  readonly whenIdle?: "next_turn" | "refuse";
};

export async function steerMessage(env: SessionEnv, input: SteerInput): Promise<SendMessageOutput> {
  const mode = input.mode ?? SessionRequestDisposition.Inject;
  if (mode === SessionRequestDisposition.NextTurn) {
    throw new SessionRefused("not_a_steer", "a steer is an `inject` or a `redirect`; a message that waits is `sendMessage`");
  }
  const uow = env.uow;
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
  requireState(session, [SessionState.Active, SessionState.Suspended], "take a steer");
  await requireTaskFolder(env, session);
  if (input.idempotencyKey !== undefined && input.idempotencyKey !== null) {
    const seen = await uow.requests.byKey(session.id, input.idempotencyKey);
    if (seen !== null) {
      return await outputOf(env, seen, false);
    }
  }
  const refuse = input.whenIdle === "refuse";
  const turn = await uow.turns.current(session.id);
  if (turn === null || turn.state === SessionTurnState.Pending) {
    if (refuse) {
      throw new SessionRefused("not_running", "no turn of this session is running to take the steer");
    }
    return await sendMessage(env, input);
  }
  if (steerCapability(turn.request, turn.harness).kind !== SteerDelivery.Live) {
    if (refuse) {
      throw new SessionRefused("not_steerable", "the running turn takes no message before it ends");
    }
    return await sendMessage(env, input);
  }
  const waiting = sessionTurnStateSuspended(turn.state);
  const request = await requestFor(env, session, input, {
    kind: SessionRequestKind.Steer,
    disposition: mode,
    reason: input.reason ?? null,
    busy: true,
    whenIdle: input.whenIdle ?? "next_turn",
  });
  const steerer = actorOfCaller(input.caller);
  await uow.turnActions.append(
    newSessionTurnAction({ sessionId: session.id, turnId: turn.id, requestId: request.id, kind: TurnActionKind.Steer, actorId: steerer.id, actorKind: steerer.kind }),
  );
  wakeTurnAfterCommit(env, turn.id);
  if (!(waiting && mode === SessionRequestDisposition.Redirect)) {
    return await outputOf(env, request, true);
  }
  const now = env.clock.now();
  const redirect: AiRedirect = {
    kind: "redirect",
    message: request.content,
    reason: input.reason || "the request changed",
    by: input.caller.id,
    ref: request.id,
  };
  if (await uow.turns.resolve(turn.id, [jsonCopy(redirect) as Record<string, unknown>], now)) {
    request.appliedToTurnId = turn.id;
    request.appliedAt = now;
    await uow.requests.move(request, RequestEventKind.Apply);
    await uow.sessions.move(session, SessionMoveKind.Resume);
    return await outputOf(env, request, true);
  }
  if (refuse) {
    throw new SessionRefused("not_running", "the waiting turn was answered before the steer reached it");
  }
  request.kind = SessionRequestKind.Message;
  request.disposition = SessionRequestDisposition.NextTurn;
  await uow.requests.save(request);
  await drainQueue(env, session);
  return await outputOf(env, request, true);
}

export type ListQueueInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly all?: boolean;
  readonly limit?: number;
};

export type ListQueueOutput = {
  readonly items: readonly SessionRequest[];
  readonly depth: number;
  readonly lease: QueueLeaseView | null;
};

export async function listQueue(env: SessionEnv, input: ListQueueInput): Promise<ListQueueOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  const limit = input.limit ?? 100;
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
    throw new SessionRefused("invalid_limit", "limit is a whole number from 1 to 500");
  }
  const items =
    input.all === true ? await env.uow.requests.ofSession(session.id, { limit }) : await env.uow.requests.queued(session.id);
  const lease = await leaseState(env, session.id);
  return {
    items: [...items],
    depth: await env.uow.requests.depth(session.id),
    lease:
      lease.kind === LeaseKind.Held
        ? { requestId: lease.lease.requestId, holder: lease.lease.holder, expiresAt: lease.lease.expiresAt }
        : null,
  };
}

export type WithdrawRequestInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly requestId: string;
};

export type WithdrawRequestOutput = {
  readonly request: SessionRequest;
  readonly withdrawn: boolean;
};

export async function withdrawRequest(env: SessionEnv, input: WithdrawRequestInput): Promise<WithdrawRequestOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
  const request = await env.uow.requests.locked(input.requestId);
  if (request === null || request.sessionId !== session.id) {
    throw new SessionNotFound("request_not_found", `no request ${input.requestId} in this session`);
  }
  if (request.authorId !== input.caller.id && !(await sessionAccess(env, input.caller, session, SessionAction.Admin))) {
    throw new SessionNotFound("request_not_found", `no request ${input.requestId} in this session`);
  }
  if (request.state !== SessionRequestState.Queued) {
    return { request, withdrawn: false };
  }
  if (requestHasUnresolvedAttempt(request)) {
    return { request, withdrawn: false };
  }
  const lease = await leaseState(env, session.id);
  if (lease.kind === LeaseKind.Held && lease.lease.requestId === request.id) {
    throw new SessionConflict("queue_locked", "this message is being edited: save or cancel the edit first");
  }
  const takenBy = requestTakenBy(request);
  if (takenBy !== null) {
    const turn = await env.uow.turns.get(takenBy);
    if (turn !== null && !sessionTurnStateTerminal(turn.state)) {
      return { request, withdrawn: false };
    }
  }
  if (requestOriginOf(request.options) !== null) {
    throw new SessionRefused("not_user_request", `request ${request.id} is an automatic update and cannot be taken back`);
  }
  if (!(await env.uow.requests.move(request, RequestEventKind.Withdraw))) {
    return { request: (await env.uow.requests.get(request.id)) ?? request, withdrawn: false };
  }
  return { request, withdrawn: true };
}

export type ExpireQueuedRequestsInput = {
  readonly limit?: number;
};

export type ExpireQueuedRequestsOutput = {
  readonly expired: readonly string[];
};

export async function expireQueuedRequests(
  env: SessionEnv,
  input: ExpireQueuedRequestsInput = {},
): Promise<ExpireQueuedRequestsOutput> {
  const now = env.clock.now();
  const expired: string[] = [];
  for (const request of await env.uow.requests.expired(now, { limit: input.limit ?? 200 })) {
    if (requestHasUnresolvedAttempt(request)) {
      continue;
    }
    if (await env.uow.requests.move(request, RequestEventKind.Expire)) {
      expired.push(request.id);
    }
  }
  return { expired };
}
