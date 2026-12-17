/**
 * The request queue: `sendMessage`, `steerMessage`, `listQueue`, `withdrawRequest`, and `expireQueuedRequests`.
 *
 * A message is **queued, not refused**: it is the next thing to say, and refusing it makes a person retype it or lose it.
 * `sendMessage` starts a turn when the session is free; when a turn is running, waiting for a person, or already pending,
 * the message is kept in the session's queue (`SessionRequest`), in order, and says what it waits on: the turn, its state,
 * since when, and how many are waiting (`QueueWaitingOn`). The queue becomes turns at the boundaries (`QueueDrain.ts`). What
 * contradicts a turn in flight (an edit, closing the session) is still refused: queueing it would give the caller
 * the opposite of what they asked.
 *
 * `generate` and `startTurn` keep their contract: they run or start a turn *now*, and refuse when they cannot. A host that
 * wants the queue calls `sendMessage`, then runs the `pending` turn it was given (`executeTurn`), if it was given one.
 *
 * - **A retried send is one request.** `idempotencyKey` is unique per session: the same key returns the request it made.
 * - **The queue is bounded**: `queue.maxDepth` (20): past it the newest is refused (`queue_full`), because the sender is
 *   present to be told. A request waits `queue.ttlSeconds` (a day), then it is `expired`, never applied silently.
 * - **Nothing is deleted.** A withdrawn, expired, coalesced or dropped request keeps its row (`listQueue({ all: true })`).
 * - **A queued message can be promoted and edited** (`SessionQueueEdit.ts`): made a steer of the turn in flight, or its text replaced in
 *   place under an edit lease that holds the drain. A message being edited is not withdrawn (`queue_locked`).
 * - Nothing here commits: the caller does.
 *
 * Deviation: a Python `timedelta` (`expires_in`) is a number of seconds (`expiresInSeconds`).
 */

import type { AiAgentConfig } from "@agent-harness/agent/records/AgentConfig";
import { type AiRedirect } from "@agent-harness/agent/records/Suspension";
import type { AiCaller } from "@agent-harness/core/Caller";
import { CONTEXT_REFERENCE_KINDS, ContextReferenceKind } from "@agent-harness/core";
import { newId } from "@agent-harness/core/Ids";
import { jsonCopy } from "@agent-harness/core/JsonCopy";
import { type AiMessage, AiRole, aiMessageFromText, aiMessageModelText, aiMessageText, aiMessageWithCaller, aiMessageWithId } from "@agent-harness/core/Messages";
import { SessionAction } from "../Access";
import { takesSteers } from "../Coding";
import { SessionConflict, SessionNotFound, SessionRefused } from "../Errors";
import { emitCommandExpansion, emitSkillExpansion, expandCommandMessage, expandSkillMessage, withCommandParts } from "../Commands";
import type { SkillExpansionNote } from "../Commands";
import type { CommandExpansionNote } from "../Commands";
import { gateUserPrompt } from "../Hooks";
import {
  DEFAULT_QUEUE_DEPTH,
  DEFAULT_QUEUE_TTL_SECONDS,
  type QueueLeaseView,
  type Session,
  RequestEventKind,
  SessionMoveKind,
  SessionRequestDisposition,
  SessionRequestKind,
  SessionRequestState,
  type SessionRequest,
  SessionState,
  type SessionTurn,
  SessionTurnState,
  TurnActionKind,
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
import { type SessionEnv, loadSession, sessionAccess, requireState, timelineOf } from "./Support";
import { loadRunSettings } from "./TurnRunner";
import { actorOfCaller } from "./TurnStart";

/** What a queued request is waiting for: the turn that holds the session, its state and since when, and how many wait. */
export type QueueWaitingOn = {
  /** Null when the session is not running a turn but cannot take one (closed is refused earlier). */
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
  /** How long it waits, in seconds; the queue's `ttlSeconds` when left out. */
  readonly expiresInSeconds?: number | null;
  /** What the turn it starts is asked, as `generate` takes them. */
  readonly settings?: AiAgentConfig | null;
  readonly instructions?: string | null;
  readonly stream?: boolean;
  readonly metadata?: Readonly<Record<string, string>>;
  /** The timeline the turn goes on (a branch, a thread that is not the active one); null: the active one at the drain. */
  readonly timelineId?: string | null;
  /**
   * What a client's own turn carries, as `startTurn` takes it: its agent, its record of what it asked, its id for the turn
   * (unique in the tenant; a request carrying one is never coalesced: it is that turn and no other), its trace.
   */
  readonly agent?: AgentSpec | null;
  readonly clientData?: Readonly<Record<string, unknown>>;
  readonly externalRef?: string | null;
  readonly traceparent?: string | null;
  /**
   * A message that starts with `/name` is looked up as a command and, when it is a prompt command, replaced by its expansion
   * (docs/COMMANDS.md, "The message gate"). Off unless the client sets it: a typed slash is text by default.
   */
  readonly expandCommands?: boolean;
  /**
   * The text read for `$skill` mentions, whose registered skills' bodies are appended to the message (docs/COMMANDS.md, "Skill mentions").
   * Left out, a message that sets `expandCommands` is read as typed; `commands.run` gives the arguments the person typed, so a
   * command's own template is never read for mentions.
   */
  readonly mentionText?: string;
  /** The message already is the expansion of this command (`commands.run` made it): the expansion is recorded like a gate's. */
  readonly expansion?: CommandExpansionNote;
  /** With `expansion`: the line the person typed for the command (`/name arguments`). It is stored as the shown text next to the expansion, as the gate stores it. */
  readonly commandLine?: string;
  /**
   * The pills of the message, typed next to its text (`turns.start` `references`). A `skill` is loaded like a `$name` mention (and
   * even when `expandCommands` is off: a reference is an explicit request); `file`, `folder` and `image` are recorded and the text
   * stays as typed. A kind the host does not know is not an error: it comes back in `ignoredReferences`.
   */
  readonly references?: readonly { readonly kind: string; readonly id: string; readonly label?: string }[];
};

/** A reference the host did not take. */
export type IgnoredReference = { readonly kind: string; readonly id: string };

export type SendMessageOutput = {
  readonly request: SessionRequest;
  /** The `pending` turn this message started, or one that started with it: run it (`executeTurn`). */
  readonly turn: SessionTurn | null;
  /** It is waiting its turn. */
  readonly queued: boolean;
  readonly waitingOn: QueueWaitingOn | null;
  /** False when the idempotency key had made this request already. */
  readonly created: boolean;
  /** The references of the message the host did not take (an unknown kind); `[]` when it took all. */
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
  // read again: a drain applied it through its own copy of the row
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

/** The request a send makes, queued, in the session's order: refused when the queue is full and the session is busy. */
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
  if (options.busy && depth >= limit) {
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
  let expansion: CommandExpansionNote | null = input.expansion ?? null;
  let mentioned: readonly SkillExpansionNote[] = [];
  let unresolved: readonly string[] = [];
  const references = input.references ?? [];
  const known: ReadonlySet<string> = new Set(CONTEXT_REFERENCE_KINDS);
  const ignored: IgnoredReference[] = references.filter((one) => !known.has(one.kind)).map((one) => ({ kind: one.kind, id: one.id }));
  const typedSkills = references.filter((one) => one.kind === ContextReferenceKind.Skill).map((one) => one.id);
  // what the person typed, before a command's expansion replaces it: the text read for `$skill` mentions
  const typed = aiMessageText(content);
  if (input.expandCommands === true) {
    const expanded = await expandCommandMessage(env, session, content, input.caller);
    content = expanded.message;
    expansion = expanded.note ?? expansion;
  } else if (input.expansion !== undefined && input.commandLine !== undefined) {
    content = withCommandParts(content, input.commandLine, input.expansion.name, aiMessageModelText(content));
  }
  if (input.expandCommands === true || input.mentionText !== undefined || typedSkills.length > 0) {
    // the text is read for `$name` mentions only when the client asked (`expandCommands`, `mentionText`); typed skills always load
    const reads = input.expandCommands === true || input.mentionText !== undefined;
    const skills = expandSkillMessage(env, content, reads ? (input.mentionText ?? typed) : "", session.id, typedSkills);
    content = skills.message;
    mentioned = skills.notes;
    unresolved = skills.unresolved;
  }
  // the deployment's `user_prompt_submit` gate: before anything is stored
  content = await gateUserPrompt(env, session, content);
  if (expansion !== null) {
    emitCommandExpansion(env, session, expansion, aiMessageModelText(content).length);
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
    // a timeline of another session is not found
    await timelineOf(env, session, input.timelineId);
  }
  const whenIdle = options.whenIdle ?? "next_turn";
  const extras: readonly (readonly [string, unknown])[] = [
    ["agent", input.agent !== undefined && input.agent !== null ? agentSpecDump(input.agent) : null],
    ["client_data", Object.keys(input.clientData ?? {}).length > 0 ? { ...input.clientData } : null],
    ["external_ref", input.externalRef ?? null],
    ["traceparent", input.traceparent ?? null],
    // what the message named and what came of it: a retry knows them, and the turn tells them (`skill.loaded`)
    ["references", references.length > 0 ? references.map((one) => ({ ...one })) : null],
    ["ignored_references", ignored.length > 0 ? ignored : null],
    ["skills_loaded", mentioned.length > 0 ? mentioned.map((one) => ({ ...one })) : null],
    ["unresolved", unresolved.length > 0 ? [...unresolved] : null],
    // the drain's: `QueueDrain.ts`
    ["when_idle", whenIdle !== "next_turn" ? whenIdle : null],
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

/** Say something to a session. It starts a turn if it can, and is queued if it cannot; it is never refused for being early. */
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
  // a free session takes it at once; a busy one leaves it queued
  await drainQueue(env, session, { strict: true });
  return await outputOf(env, request, true);
}

/**
 * A message that changes the turn in flight. `inject` adds to what it is doing (said before its next model call, once no
 * tool batch is open); `redirect` changes its goal (its open calls are abandoned, then this is said).
 */
export type SteerInput = SendMessageInput & {
  /** Defaults to `inject`. */
  readonly mode?: SessionRequestDisposition;
  /** A redirect's why: what the abandoned calls are told. */
  readonly reason?: string | null;
  /**
   * What it is when no turn takes it: the next turn's message (`next_turn`), or (`refuse`) refused at once (`not_running`,
   * `not_steerable`), and dropped at the drain (`not_applied`) when the turn it was queued for ends before applying it.
   */
  readonly whenIdle?: "next_turn" | "refuse";
};

/**
 * Steer the turn that is running, or waiting. A steer reaches a running turn through the queue (its process takes it up
 * within a poll and applies it at its next boundary: `queued` until the loop says it applied it, and the next turn's message
 * if the turn ended first). A **redirect of a waiting turn** is an answer to it: the turn becomes `pending` with the
 * redirect, and a worker takes it up (`executeTurn`); an **inject** of a waiting turn waits for the batch, queued, and is
 * applied after it resolves. A steer that finds no turn running (the session is free, or a turn is pending) is just a
 * message, and so is a steer of a **coding turn whose harness takes no message mid-turn** (`takesSteers`: `claude_code` and
 * `pi`, which run their own loop, G32): it is queued as the next turn's message, and says so, rather than handed to a loop
 * that would not apply it. With `whenIdle: "refuse"` none of these is a message: the steer is refused, and one the turn
 * ended before applying is dropped at the drain, because the host owns what a next turn is (it may be a run of its own, with
 * its own charge).
 */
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
    // nothing is running: it is the next thing to say
    if (refuse) {
      throw new SessionRefused("not_running", "no turn of this session is running to take the steer");
    }
    return await sendMessage(env, input);
  }
  if (!takesSteers(turn.request)) {
    // a coding turn on a harness that reads its prompt once: the next turn's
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
  // the steer is accepted for this turn: who steered it is the host's caller, and `turn.steered` is emitted with the row
  const steerer = actorOfCaller(input.caller);
  await uow.turnActions.append(
    newSessionTurnAction({ sessionId: session.id, turnId: turn.id, requestId: request.id, kind: TurnActionKind.Steer, actorId: steerer.id, actorKind: steerer.kind }),
  );
  if (!(waiting && mode === SessionRequestDisposition.Redirect)) {
    // delivered to the running turn by its process, or after the wait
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
    // answered first: the turn is pending, not running, and the refusal undoes the request with the rest
    throw new SessionRefused("not_running", "the waiting turn was answered before the steer reached it");
  }
  // it was answered first
  request.kind = SessionRequestKind.Message;
  request.disposition = SessionRequestDisposition.NextTurn;
  await uow.requests.save(request);
  await drainQueue(env, session);
  return await outputOf(env, request, true);
}

export type ListQueueInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  /** Every request and what became of it (newest first), not only what is waiting. */
  readonly all?: boolean;
  /** 1 to 500; 100 when left out. */
  readonly limit?: number;
};

export type ListQueueOutput = {
  /** Waiting ones in `seq` order; with `all`, newest first. */
  readonly items: readonly SessionRequest[];
  /** How many are waiting: what a UI shows as "3 messages waiting". */
  readonly depth: number;
  /** The edit lease the queue is held by, if one is live (what a second client shows as "being edited"): null otherwise. */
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
  /** False: it was not waiting any more (`ignored`): a turn it started exists, and the way back is a branch. */
  readonly withdrawn: boolean;
};

/**
 * Take back a request that is still queued. Its author, or whoever may administer the session, may. A steer its running turn
 * has taken (`TAKEN_BY`: its loop has it, and applies it at its next boundary) is not taken back.
 */
export async function withdrawRequest(env: SessionEnv, input: WithdrawRequestInput): Promise<WithdrawRequestOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Run });
  // against the running turn taking it this moment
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
  const lease = await leaseState(env, session.id);
  if (lease.kind === LeaseKind.Held && lease.lease.requestId === request.id) {
    throw new SessionConflict("queue_locked", "this message is being edited: save or cancel the edit first");
  }
  const takenBy = requestTakenBy(request);
  if (takenBy !== null) {
    // a steer its turn's loop has: it will hear it
    const turn = await env.uow.turns.get(takenBy);
    if (turn !== null && !sessionTurnStateTerminal(turn.state)) {
      return { request, withdrawn: false };
    }
  }
  // one conditional update: a request that ended since it was read (applied, expired) is not withdrawn
  if (!(await env.uow.requests.move(request, RequestEventKind.Withdraw))) {
    return { request: (await env.uow.requests.get(request.id)) ?? request, withdrawn: false };
  }
  return { request, withdrawn: true };
}

export type ExpireQueuedRequestsInput = {
  /** 1 to 2000; 200 when left out. */
  readonly limit?: number;
};

export type ExpireQueuedRequestsOutput = {
  readonly expired: readonly string[];
};

/** The sweep for requests that waited past their time: each is `expired`, announced by its state, never applied. Does not commit. */
export async function expireQueuedRequests(
  env: SessionEnv,
  input: ExpireQueuedRequestsInput = {},
): Promise<ExpireQueuedRequestsOutput> {
  const now = env.clock.now();
  const expired: string[] = [];
  for (const request of await env.uow.requests.expired(now, { limit: input.limit ?? 200 })) {
    if (await env.uow.requests.move(request, RequestEventKind.Expire)) {
      expired.push(request.id);
    }
  }
  return { expired };
}
