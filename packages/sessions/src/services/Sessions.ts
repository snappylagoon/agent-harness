/**
 * Session CRUD: `createSession`, `getSession`, `listSessions`, `updateSession`, `deleteSession`.
 *
 * Each is one input and one output. A session is the caller's: someone else's is not found. Nothing here runs the loop;
 * `SessionGeneration` does that.
 */

import { type AgentRole, type AiCaller, AiErrorCode, OPERATIONS } from "@agent-harness/core";
import { SessionAction, visibilityNothing } from "../Access";
import { OperationDecidedBy } from "@agent-harness/core/operations/Run";
import { SessionConflict, SessionRefused } from "../Errors";
import { recordPersonRun } from "../OperationRuns";
import { changedKeys, ConfigLayer, emitConfigChange, emitSessionEnd } from "../Hooks";
import {
  BranchReason,
  DEFAULT_TENANT,
  newSession,
  newSessionTimeline,
  SessionMoveKind,
  SessionState,
} from "../records";
import type { Session, SessionFileBlob, SessionTimeline, SessionTurn } from "../records";
import { sessionPrefix } from "../Trace";
import { bindAgentToSession } from "./SessionAgentBinding";
import { bindProjectToSession, resolveSessionProject } from "./SessionProjectBinding";
import { reinstate } from "./SessionMemoryForget";
import { loadSession, sessionAccess, requireInput, requireIntRange, requireNonEmpty, requireState } from "./Support";
import type { SessionEnv } from "./Support";

// ── create ─────────────────────────────────────────────────────────────────────

export type CreateSessionInput = {
  readonly caller: AiCaller;
  /** The client's name for the agent: opaque, the client checked it. */
  readonly agentRef: string;
  /** The client: a service sets its connection's. */
  readonly tenant?: string;
  readonly sessionType?: string;
  /** A person's, as if renamed: never replaced by a generated one. */
  readonly title?: string | null;
  /** What started it: manual, a schedule, an event ... */
  readonly trigger?: string;
  /** e.g. `rootly:incident_opened` */
  readonly source?: string | null;
  /** The session (or run) that started this one: lineage, not integrity. */
  readonly parentSessionId?: string | null;
  readonly parentTurnId?: string | null;
  /** A sub-agent's session: the lead's tool call that started it. */
  readonly parentCallId?: string | null;
  /** The client's own words (a team, a cost centre): never read here. */
  readonly labels?: Readonly<Record<string, string>>;
  /** An event's id: the same (trigger, source, key) is the same session, returned and not made again. */
  readonly idempotencyKey?: string | null;
  /** The id the new session takes, made by the client so it can show the chat before the host answers. A session with this id that the caller may view is returned (`created: false`); another person's is refused with `idempotency_key_taken`. */
  readonly sessionId?: string;
  /** The client's name for the team the session runs for: opaque, copied onto every fact (a search's `teamRefs`). */
  readonly teamRef?: string | null;
  /** A catalog agent to bind the new session to (docs/AGENTS.md); refused as `bindSessionAgent` refuses, and then no session is made. */
  readonly agent?: string;
  /** The role of that binding: `primary` (default), or `delegate` for the child session of a catalog delegate. */
  readonly agentRole?: AgentRole;
  /** A project (id or slug) the session works in; unknown or not visible to the caller: refused, and no session is made. */
  readonly project?: string;
  /** The task folder inside the project: a plain folder name; only with `project`. Never created here. */
  readonly workspace?: string;
};

export type CreateSessionOutput = {
  readonly session: Session;
  /** The root; the session's active one. */
  readonly timeline: SessionTimeline;
  /** False when the key had a session already: that one is returned (only to a caller that may view it). */
  readonly created: boolean;
};

/**
 * A session with its root timeline, owned by the caller. The type must exist and be active. With an `idempotencyKey`, a
 * delivery that was already seen returns the session it made (`created: false`), however many arrive, however close
 * together.
 */
const CLIENT_SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/;

export async function createSession(env: SessionEnv, input: CreateSessionInput): Promise<CreateSessionOutput> {
  requireInput(input.agentRef.length > 0, "agentRef must not be empty");
  requireNonEmpty("tenant", input.tenant);
  requireNonEmpty("sessionType", input.sessionType);
  requireNonEmpty("trigger", input.trigger);
  requireNonEmpty("idempotencyKey", input.idempotencyKey);
  requireNonEmpty("teamRef", input.teamRef);
  requireInput(input.workspace === undefined || input.project !== undefined, "workspace needs a project");
  const tenant = input.tenant ?? DEFAULT_TENANT;
  const sessionType = input.sessionType ?? "chat";
  const trigger = input.trigger ?? "manual";
  const source = input.source ?? null;
  const uow = env.uow;
  const kind = await uow.sessionTypes.get(sessionType);
  if (kind === null || !kind.active) {
    throw new SessionRefused("unknown_session_type", `no active session type '${sessionType}'`);
  }
  requireInput(input.sessionId === undefined || CLIENT_SESSION_ID.test(input.sessionId), "sessionId must be 8 to 64 letters, digits, - or _");
  if (input.sessionId !== undefined) {
    const known = await uow.sessions.get(input.sessionId);
    if (known !== null) {
      return await alreadyMade(env, known, input.caller);
    }
  }
  const key = input.idempotencyKey ?? null;
  if (key !== null) {
    const seen = await uow.sessions.byKey(trigger, source, key, { tenant });
    if (seen !== null) {
      return await alreadyMade(env, seen, input.caller);
    }
  }
  // Resolved before the session is made, so a refusal leaves nothing behind.
  const project = input.project === undefined ? null : await resolveSessionProject(env, input.caller, tenant, input.project, input.workspace);
  const title = input.title ?? null;
  const session = newSession({
    ...(input.sessionId === undefined ? {} : { id: input.sessionId }),
    agentRef: input.agentRef,
    tenant,
    sessionType: kind.code,
    ownerId: input.caller.id,
    title,
    trigger,
    source,
    parentSessionId: input.parentSessionId ?? null,
    parentTurnId: input.parentTurnId ?? null,
    parentCallId: input.parentCallId ?? null,
    labels: { ...input.labels },
    idempotencyKey: key,
    teamRef: input.teamRef ?? null,
  });
  if (key === null) {
    await uow.sessions.add(session);
  } else if (!(await uow.sessions.addOnce(session))) {
    // Another unit made it between the look and the insert.
    const seen = await uow.sessions.byKey(trigger, source, key, { tenant });
    if (seen === null) {
      throw new SessionConflict("session_being_made", "a session for this key is being made: try again");
    }
    return await alreadyMade(env, seen, input.caller);
  }
  const timeline = newSessionTimeline({
    sessionId: session.id,
    branchReason: BranchReason.Root,
    createdBy: input.caller.id,
  });
  await uow.timelines.add(timeline);
  // Set once both rows exist: they point at each other.
  session.activeTimelineId = timeline.id;
  await uow.sessions.save(session);
  if (project !== null) {
    await bindProjectToSession(env, session, project, input.workspace);
  }
  if (input.agent !== undefined) {
    await bindAgentToSession(env, session, input.agent, input.caller, input.agentRole);
  }
  return { session, timeline, created: true };
}

/**
 * The session a key made, when the caller may view it. Another person's is never returned (a key is not a way in): the caller is
 * refused with `idempotency_key_taken`, which says the key is in use and nothing of the session.
 */
async function alreadyMade(env: SessionEnv, seen: Session, caller: AiCaller): Promise<CreateSessionOutput> {
  if (!(await sessionAccess(env, caller, seen, SessionAction.View))) {
    throw new SessionConflict("idempotency_key_taken", "this idempotency key was used by another caller: use a key of your own");
  }
  const timeline = seen.activeTimelineId !== null ? await env.uow.timelines.get(seen.activeTimelineId) : null;
  if (timeline === null) {
    // Made by a unit that has not finished: it is not ours to complete.
    throw new SessionConflict("session_being_made", "a session for this key is being made: try again");
  }
  return { session: seen, timeline, created: false };
}

// ── get ────────────────────────────────────────────────────────────────────────

export type GetSessionInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
};

export type GetSessionOutput = {
  readonly session: Session;
  /** The last turn of the active timeline; null while it is empty. */
  readonly head: SessionTurn | null;
  /** Turns on the active timeline. */
  readonly turnCount: number;
};

export async function getSession(env: SessionEnv, input: GetSessionInput): Promise<GetSessionOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  if (session.activeTimelineId === null) {
    return { session, head: null, turnCount: 0 };
  }
  const timelines = env.uow.timelines;
  return {
    session,
    head: await timelines.head(session.activeTimelineId),
    turnCount: await timelines.turnCount(session.activeTimelineId),
  };
}

// ── list ───────────────────────────────────────────────────────────────────────

export type ListSessionsInput = {
  readonly caller: AiCaller;
  readonly agentRef?: string | null;
  readonly sessionType?: string | null;
  readonly state?: SessionState | null;
  readonly trigger?: string | null;
  readonly source?: string | null;
  readonly parentSessionId?: string | null;
  readonly projectId?: string | null;
  /** Only the sessions bound to no project when true; refused together with `projectId`. */
  readonly noProject?: boolean | null;
  /** Only the sessions that have no parent (not a sub-agent's) when true. */
  readonly topLevel?: boolean | null;
  /** Every one of them must match. */
  readonly labels?: Readonly<Record<string, string>>;
  /** `nextCursor` of the previous page. */
  readonly cursor?: string | null;
  /** 1 to 200; 50 when left out. */
  readonly limit?: number;
};

export type ListSessionsOutput = {
  /** Newest activity first. */
  readonly items: readonly Session[];
  readonly nextCursor: string | null;
};

function cursorOf(session: Session): string {
  if (session.updatedAt === null) {
    throw new Error("a stored session has an updatedAt");
  }
  return `${session.updatedAt.toISOString()}|${session.id}`;
}

const ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function parseCursor(cursor: string): readonly [Date, string] {
  const at = cursor.indexOf("|");
  const stamp = at < 0 ? "" : cursor.slice(0, at);
  const ident = at < 0 ? "" : cursor.slice(at + 1);
  const when = new Date(stamp);
  if (at < 0 || Number.isNaN(when.getTime()) || !ID_PATTERN.test(ident)) {
    throw new SessionRefused("invalid_cursor", "the cursor is not one this operation gave");
  }
  return [when, ident];
}

/** `noProject` and `projectId` select opposite sets: asking for both is a mistake, not an empty page. */
function requireNoProjectAlone(input: { readonly noProject?: boolean | null; readonly projectId?: string | null }): void {
  requireInput(!(input.noProject === true && input.projectId != null), "no_project and project_id cannot be combined");
}

/** The caller's sessions, most recently active first, one page at a time. */
export async function listSessions(env: SessionEnv, input: ListSessionsInput): Promise<ListSessionsOutput> {
  const limit = input.limit ?? 50;
  requireIntRange("limit", limit, 1, 200);
  requireNoProjectAlone(input);
  const rows = await env.uow.sessions.list({
    ownerId: input.caller.id,
    agentRef: input.agentRef ?? null,
    sessionType: input.sessionType ?? null,
    state: input.state ?? null,
    trigger: input.trigger ?? null,
    source: input.source ?? null,
    parentSessionId: input.parentSessionId ?? null,
    projectId: input.projectId ?? null,
    noProject: input.noProject ?? null,
    topLevel: input.topLevel ?? null,
    labels: input.labels ?? {},
    before: input.cursor !== null && input.cursor !== undefined ? parseCursor(input.cursor) : null,
    // One more than a page says whether there is another.
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  const more = rows.length > limit;
  return { items: page, nextCursor: more ? cursorOf(page[page.length - 1] as Session) : null };
}

/**
 * Every session the caller may view, whoever owns it: what a runs page or an analytics job reads. What the caller may see
 * is the access policy's (`SessionEnv.access`), put in the query; the rest narrows it.
 */
export type ListAllSessionsInput = ListSessionsInput & {
  readonly ownerId?: string | null;
  /** Inclusive. */
  readonly createdFrom?: Date | null;
  /** Exclusive. */
  readonly createdTo?: Date | null;
};

/** The sessions the caller may view, most recently active first, one page at a time. A caller who may view none gets an empty page, not an error. */
export async function listAllSessions(env: SessionEnv, input: ListAllSessionsInput): Promise<ListSessionsOutput> {
  const limit = input.limit ?? 50;
  requireIntRange("limit", limit, 1, 200);
  requireNoProjectAlone(input);
  const visible = env.access.visibility(input.caller);
  if (visibilityNothing(visible)) {
    return { items: [], nextCursor: null };
  }
  const rows = await env.uow.sessions.list({
    ownerId: input.ownerId ?? null,
    visible,
    agentRef: input.agentRef ?? null,
    sessionType: input.sessionType ?? null,
    state: input.state ?? null,
    trigger: input.trigger ?? null,
    source: input.source ?? null,
    parentSessionId: input.parentSessionId ?? null,
    projectId: input.projectId ?? null,
    noProject: input.noProject ?? null,
    topLevel: input.topLevel ?? null,
    labels: input.labels ?? {},
    createdFrom: input.createdFrom ?? null,
    createdTo: input.createdTo ?? null,
    before: input.cursor !== null && input.cursor !== undefined ? parseCursor(input.cursor) : null,
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  const more = rows.length > limit;
  return { items: page, nextCursor: more ? cursorOf(page[page.length - 1] as Session) : null };
}

// ── update ─────────────────────────────────────────────────────────────────────

/**
 * Only what is set changes: `title: null` clears the title, and leaving it out leaves it. A title set here is a person's,
 * which a generated one never replaces; a cleared one may be generated again.
 */
export type UpdateSessionInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly title?: string | null;
  /** `closed` or `active`: the others are the session's own. */
  readonly state?: SessionState | null;
  /** Switch to another branch of this session. */
  readonly activeTimelineId?: string | null;
  /** When given, replaces the labels (a key is dropped by leaving it out). */
  readonly labels?: Readonly<Record<string, string>> | null;
};

export type UpdateSessionOutput = {
  readonly session: Session;
};

export async function updateSession(env: SessionEnv, input: UpdateSessionInput): Promise<UpdateSessionOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Admin });
  /** The settings this write changed, by name: the hook event never carries a value. */
  const changed: string[] = [];
  if (input.state !== undefined && input.state !== null) {
    if (input.state !== SessionState.Active && input.state !== SessionState.Closed) {
      throw new SessionRefused("state_not_settable", "a session is closed or reopened; the rest is its own");
    }
    if (session.state === SessionState.Suspended) {
      throw new SessionConflict("session_state", "a suspended session ends its wait first");
    }
    const before = session.state;
    if (before !== input.state) {
      if (!(await env.uow.sessions.move(session, input.state === SessionState.Closed ? SessionMoveKind.Close : SessionMoveKind.Reopen))) {
        throw new SessionConflict("session_state", "the session's state changed meanwhile: ask again");
      }
      changed.push("state");
    }
    if (input.state === SessionState.Closed && before !== SessionState.Closed) {
      emitSessionEnd(env, session, { reason: "closed", fromState: before, toState: input.state });
    }
  }
  if (input.activeTimelineId !== undefined && input.activeTimelineId !== null) {
    requireState(session, [SessionState.Active], "switch branch");
    const target = await env.uow.timelines.get(input.activeTimelineId);
    if (target === null || target.sessionId !== session.id) {
      throw new SessionRefused("unknown_timeline", "that timeline is not a branch of this session");
    }
    if (session.activeTimelineId !== target.id) {
      changed.push("activeTimelineId");
    }
    session.activeTimelineId = target.id;
  }
  if (input.title !== undefined) {
    if (session.title !== input.title) {
      changed.push("title");
    }
    session.title = input.title;
    // a person's rename is a run of its own (`decidedBy: person`, no attempt) that supersedes the run that set the title before
    session.titleRunId =
      input.title === null
        ? null
        : (
            await recordPersonRun(env.uow, {
              tenant: session.tenant,
              sessionId: session.id,
              timelineId: session.activeTimelineId ?? "",
              operation: OPERATIONS["title.generate"].id,
              result: { text: input.title, address: OperationDecidedBy.Person },
              supersedesRunId: session.titleRunId,
              at: env.clock.now(),
            })
          ).id;
  }
  if (input.labels !== undefined && input.labels !== null) {
    changed.push(...changedKeys({ labels: session.labels }, { labels: input.labels }));
    session.labels = { ...input.labels };
    await passLabelsDown(env, session);
  }
  session.updatedAt = env.clock.now();
  await env.uow.sessions.save(session);
  emitConfigChange(env, {
    layer: ConfigLayer.Session,
    targetId: session.id,
    keys: changed.sort(),
    sessionId: session.id,
    tenant: session.tenant,
    sessionType: session.sessionType,
  });
  return { session };
}

/**
 * A sub-agent's session carries its lead's labels (it is made with them): when the lead's labels are replaced the children
 * follow, at any depth. A policy that shows a team its sessions by label, and a search that applies it in the SQL, then keeps
 * showing the team the sub-agents' sessions that `mayView` already lets it read. A child is a session whose lineage names the
 * lead's tool call (`parentCallId`); a fork is not one.
 */
async function passLabelsDown(env: SessionEnv, lead: Session): Promise<void> {
  for (const child of await startedBy(env, lead)) {
    child.labels = { ...lead.labels };
    await env.uow.sessions.save(child);
  }
}

/**
 * The sessions `lead` started through its tool calls, at any depth and shallowest first: the children whose lineage names a
 * call (`parentCallId`), in the lead's tenant. A fork is not one.
 */
async function startedBy(env: SessionEnv, lead: Session): Promise<Session[]> {
  const found: Session[] = [];
  const seen = new Set<string>([lead.id]);
  let level: readonly Session[] = [lead];
  while (level.length > 0) {
    const next: Session[] = [];
    for (const parent of level) {
      for (const child of await env.uow.sessions.childrenOf(parent.id)) {
        if (child.parentCallId === null || child.tenant !== lead.tenant || seen.has(child.id)) {
          continue;
        }
        seen.add(child.id);
        found.push(child);
        next.push(child);
      }
    }
    level = next;
  }
  return found;
}

// ── delete ─────────────────────────────────────────────────────────────────────

export type DeleteSessionInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
};

export type DeleteSessionOutput = {
  readonly deleted: boolean;
  /** Sessions forked from this one, or from one it started: they keep their own copy and lose only the pointer. */
  readonly forksDetached: number;
  /**
   * Where the traces of the session and of the sessions it started are kept, for the caller to remove once its transaction
   * has committed (`purgeTrace`, each): a trace is deleted after the rows are gone, never before, so a delete that does not
   * commit does not lose them.
   */
  readonly tracePrefixes: readonly string[];
  /** The blobs no live file references now, for the caller to delete from the file store once the transaction has committed; empty when no file was attached. */
  readonly fileBlobs: readonly SessionFileBlob[];
};

/**
 * The session and its facts go; a fact of another session that this session's facts had superseded (the embedder's resolution
 * links the tenant's) is active again, so deleting a session never leaves a fact superseded by one that is gone.
 */
export async function deleteWithFacts(env: SessionEnv, sessionId: string, blobs: SessionFileBlob[] = []): Promise<number> {
  const facts = (await env.uow.memories.ofSession(sessionId)).map((fact) => fact.id);
  const captures = await env.uow.browserAutomation.list("capture", sessionId, 200);
  await env.uow.browserAutomation.deleteForSession(sessionId);
  const computerCaptures = await env.uow.computerAutomation.list("capture", sessionId, 200);
  await env.uow.computerAutomation.deleteForSession(sessionId);
  for (const capture of captures) if (capture.kind === "capture" && (capture.state.phase === "ready" || capture.state.phase === "cleaned") && await env.uow.sessionFiles.countRefs(capture.tenant, capture.candidate.sha256) === 0) blobs.push({ tenant: capture.tenant, sha256: capture.candidate.sha256, storeKey: capture.state.blobKey });
  for (const capture of computerCaptures) if (capture.kind === "capture" && (capture.state.phase === "ready" || capture.state.phase === "cleaned") && await env.uow.sessionFiles.countRefs(capture.tenant, capture.candidate.sha256) === 0) blobs.push({ tenant: capture.tenant, sha256: capture.candidate.sha256, storeKey: capture.state.blobKey });
  blobs.push(...(await env.uow.automationArtifacts.deleteForSession(sessionId)));
  blobs.push(...(await env.uow.sessionFiles.deleteForSession(sessionId)));
  const forks = await env.uow.sessions.delete(sessionId);
  await reinstate(env, facts);
  return forks;
}

/** A session waiting on a person, or with a turn in flight, is not deleted. */
async function refuseWhileBusy(env: SessionEnv, session: Session): Promise<void> {
  if ((await env.uow.browserAutomation.list("capture", session.id, 200)).some(record => record.kind === "capture" && (record.nativeRelease !== "released" || record.state.phase !== "cleaned" && record.state.phase !== "ready" && record.state.phase !== "discarded"))) throw new SessionConflict(AiErrorCode.VersionConflict, "reconcile browser capture staging and native buffer release before deleting this session");
  if ((await env.uow.browserAutomation.list("page", session.id, 200)).some(record => record.kind === "page" && record.cleanup.phase !== "confirmed")) throw new SessionConflict(AiErrorCode.VersionConflict, "confirm exact native browser page cleanup before deleting this session");
  if ((await env.uow.computerAutomation.list("capture", session.id, 200)).some(record => record.kind === "capture" && (record.nativeRelease !== "released" || record.state.phase !== "cleaned" && record.state.phase !== "ready" && record.state.phase !== "discarded"))) throw new SessionConflict(AiErrorCode.VersionConflict, "reconcile computer capture staging and native buffer release before deleting this session");
  if (await env.uow.automationRuns.hasActive(session.id) || await env.uow.automationArtifacts.hasPending(session.id)) throw new SessionConflict(AiErrorCode.VersionConflict, "cancel active automation and reconcile artifact staging before deleting this session");
  if (session.state === SessionState.Suspended) {
    throw new SessionConflict("session_state", "cancel the waiting turn before deleting its session");
  }
  if (await env.uow.turns.inFlight(session.id)) {
    throw new SessionConflict("turn_running", "a turn is still in flight; cancel it before deleting its session");
  }
}

/**
 * The session and everything under it, the sessions it started (its sub-agents', at any depth) included: all of them or none,
 * so one of them suspended or running refuses the delete. A fork of it survives: a fork copies, so it loses only its pointer
 * back.
 */
export async function deleteSession(env: SessionEnv, input: DeleteSessionInput): Promise<DeleteSessionOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Admin });
  await refuseWhileBusy(env, session);
  const started = await startedBy(env, session);
  for (const child of started) {
    await refuseWhileBusy(env, child);
  }
  // the deepest first: a session is deleted after what it started
  let forks = 0;
  const fileBlobs: SessionFileBlob[] = [];
  for (const gone of [...started.reverse(), session]) {
    forks += await deleteWithFacts(env, gone.id, fileBlobs);
  }
  emitSessionEnd(env, session, { reason: "deleted", fromState: session.state, toState: null });
  const prefixes = env.trace !== null ? [session, ...started].map((gone) => sessionPrefix(gone.id)) : [];
  return { deleted: true, forksDetached: forks, tracePrefixes: prefixes, fileBlobs };
}
