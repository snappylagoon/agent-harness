
import { type AgentRole, type AiCaller, AiErrorCode, OPERATIONS, canonicalAgentId } from "@agent-harness/core";
import { SessionAction, visibilityNothing } from "../Access";
import { OperationDecidedBy } from "@agent-harness/core/Authoring";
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
import { assertTraceIdle, sessionPrefix } from "../Trace";
import { queueSessionFileBlobCleanup } from "./SessionFileBlobs";
import { retireSessionId, sessionIdRetired } from "./SessionDeletionIdentity";
import { queueSessionTraceCleanup, sessionTraceIdReserved } from "./SessionTraceCleanup";
import { inheritedChildLabels } from "./ChildReasoning";
import { bindAgentToSession } from "./SessionAgentBinding";
import { bindProjectToSession, resolveSessionProject } from "./SessionProjectBinding";
import { cancelSessionCheckpoint } from "./SessionCheckpoints";
import { cancelFactsJobsOf } from "./SessionFactsJob";
import { cancelTitleJobsOf } from "./SessionTitleJob";
import { reinstate } from "./SessionMemoryForget";
import { loadSession, sessionAccess, requireInput, requireIntRange, requireNonEmpty, requireState } from "./Support";
import type { SessionEnv } from "./Support";


export type CreateSessionInput = {
  readonly caller: AiCaller;
  readonly agentRef: string;
  readonly tenant?: string;
  readonly sessionType?: string;
  readonly title?: string | null;
  readonly trigger?: string;
  readonly source?: string | null;
  readonly parentSessionId?: string | null;
  readonly parentTurnId?: string | null;
  readonly parentCallId?: string | null;
  readonly labels?: Readonly<Record<string, string>>;
  readonly idempotencyKey?: string | null;
  readonly sessionId?: string;
  readonly teamRef?: string | null;
  readonly agent?: string;
  readonly agentRole?: AgentRole;
  readonly project?: string;
  readonly workspace?: string;
};

export type CreateSessionOutput = {
  readonly session: Session;
  readonly timeline: SessionTimeline;
  readonly created: boolean;
};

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
  if (input.sessionId !== undefined && await sessionIdRetired(env, input.sessionId)) {
    throw new SessionConflict(AiErrorCode.VersionConflict, "this deleted session id is retained for runtime cleanup");
  }
  if (input.sessionId !== undefined && await sessionTraceIdReserved(env, input.sessionId)) {
    throw new SessionConflict(AiErrorCode.VersionConflict, "this session id conflicts with a recorded trace namespace");
  }
  const project = input.project === undefined ? null : await resolveSessionProject(env, input.caller, tenant, input.project, input.workspace);
  if (input.parentSessionId !== undefined && input.parentSessionId !== null) {
    const parent = await uow.sessions.get(input.parentSessionId, { lock: true });
    requireInput(parent !== null && parent.tenant === tenant, "parent session is unavailable in this tenant");
  }
  const title = input.title ?? null;
  const session = newSession({
    ...(input.sessionId === undefined ? {} : { id: input.sessionId }),
    agentRef: canonicalAgentId(input.agentRef),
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

async function alreadyMade(env: SessionEnv, seen: Session, caller: AiCaller): Promise<CreateSessionOutput> {
  if (!(await sessionAccess(env, caller, seen, SessionAction.View))) {
    throw new SessionConflict("idempotency_key_taken", "this idempotency key was used by another caller: use a key of your own");
  }
  const timeline = seen.activeTimelineId !== null ? await env.uow.timelines.get(seen.activeTimelineId) : null;
  if (timeline === null) {
    throw new SessionConflict("session_being_made", "a session for this key is being made: try again");
  }
  return { session: seen, timeline, created: false };
}


export type GetSessionInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
};

export type GetSessionOutput = {
  readonly session: Session;
  readonly head: SessionTurn | null;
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


export type ListSessionsInput = {
  readonly caller: AiCaller;
  readonly agentRef?: string | null;
  readonly sessionType?: string | null;
  readonly state?: SessionState | null;
  readonly trigger?: string | null;
  readonly source?: string | null;
  readonly parentSessionId?: string | null;
  readonly projectId?: string | null;
  readonly noProject?: boolean | null;
  readonly topLevel?: boolean | null;
  readonly labels?: Readonly<Record<string, string>>;
  readonly cursor?: string | null;
  readonly limit?: number;
};

export type SessionListEntry = Session & {
  readonly lastUserRequestAt: Date | null;
};

export type ListSessionsOutput = {
  readonly items: readonly SessionListEntry[];
  readonly nextCursor: string | null;
};

async function listedSessions(env: SessionEnv, page: readonly Session[]): Promise<readonly SessionListEntry[]> {
  const topLevel = page.filter((session) => session.parentSessionId === null).map((session) => session.id);
  const latest = topLevel.length === 0 ? new Map<string, Date>() : await env.uow.requests.lastUserRequestAt(topLevel);
  return page.map((session) => ({
    ...session,
    lastUserRequestAt: session.parentSessionId === null ? latest.get(session.id) ?? null : null,
  }));
}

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

function requireNoProjectAlone(input: { readonly noProject?: boolean | null; readonly projectId?: string | null }): void {
  requireInput(!(input.noProject === true && input.projectId != null), "no_project and project_id cannot be combined");
}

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
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  const more = rows.length > limit;
  return { items: await listedSessions(env, page), nextCursor: more ? cursorOf(page[page.length - 1] as Session) : null };
}

export type ListAllSessionsInput = ListSessionsInput & {
  readonly ownerId?: string | null;
  readonly createdFrom?: Date | null;
  readonly createdTo?: Date | null;
};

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
  return { items: await listedSessions(env, page), nextCursor: more ? cursorOf(page[page.length - 1] as Session) : null };
}


export type UpdateSessionInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly title?: string | null;
  readonly state?: SessionState | null;
  readonly activeTimelineId?: string | null;
  readonly labels?: Readonly<Record<string, string>> | null;
};

export type UpdateSessionOutput = {
  readonly session: Session;
};

export async function updateSession(env: SessionEnv, input: UpdateSessionInput): Promise<UpdateSessionOutput> {
  const session = await loadSession(env, input.sessionId, input.caller, { lock: true, action: SessionAction.Admin });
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
      cancelSessionCheckpoint(session);
      cancelFactsJobsOf(session.id);
      cancelTitleJobsOf(session.id);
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

async function passLabelsDown(env: SessionEnv, lead: Session): Promise<void> {
  const parents = new Map([[lead.id, lead]]);
  // startedBy returns breadth first, so each immediate parent's labels are ready.
  for (const child of await startedBy(env, lead)) {
    const parent = parents.get(child.parentSessionId!)!;
    child.labels = inheritedChildLabels(parent.labels, child.labels);
    await env.uow.sessions.save(child);
    parents.set(child.id, child);
  }
}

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


export type DeleteSessionInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
};

export type DeleteSessionOutput = {
  readonly deleted: boolean;
  readonly forksDetached: number;
  readonly tracePrefixes: readonly string[];
  readonly fileBlobs: readonly SessionFileBlob[];
  /** Internal cleanup scope for app-private native harness state; filtered from the public wire response. */
  readonly deletedSessionIds: readonly string[];
};

/** Read every automation record under the deletion session lock. */
async function deletionRecords<T extends { id: string }>(load: (afterId?: string) => Promise<T[]>): Promise<T[]> {
  const records: T[] = [];
  let afterId: string | undefined;
  for (;;) {
    const page = await load(afterId);
    if (page.length === 0) return records;
    const next = page.at(-1)!.id;
    if (afterId !== undefined && next <= afterId) throw new SessionConflict(AiErrorCode.VersionConflict, "automation deletion cursor did not advance");
    records.push(...page);
    if (page.length < 200) return records;
    afterId = next;
  }
}

export async function deleteWithFacts(env: SessionEnv, sessionId: string, blobs: SessionFileBlob[] = []): Promise<number> {
  const facts = (await env.uow.memories.ofSession(sessionId)).map((fact) => fact.id);
  const captures = await deletionRecords(afterId => env.uow.browserAutomation.list("capture", sessionId, 200, afterId));
  await env.uow.browserAutomation.deleteForSession(sessionId);
  const computerCaptures = await deletionRecords(afterId => env.uow.computerAutomation.list("capture", sessionId, 200, afterId));
  await env.uow.computerAutomation.deleteForSession(sessionId);
  for (const capture of captures) if (capture.kind === "capture" && (capture.state.phase === "ready" || capture.state.phase === "cleaned") && await env.uow.sessionFiles.countRefs(capture.tenant, capture.candidate.sha256) === 0) blobs.push({ tenant: capture.tenant, sha256: capture.candidate.sha256, storeKey: capture.state.blobKey });
  for (const capture of computerCaptures) if (capture.kind === "capture" && (capture.state.phase === "ready" || capture.state.phase === "cleaned") && await env.uow.sessionFiles.countRefs(capture.tenant, capture.candidate.sha256) === 0) blobs.push({ tenant: capture.tenant, sha256: capture.candidate.sha256, storeKey: capture.state.blobKey });
  blobs.push(...(await env.uow.automationArtifacts.deleteForSession(sessionId)));
  blobs.push(...(await env.uow.sessionFiles.deleteForSession(sessionId)));
  const forks = await env.uow.sessions.delete(sessionId);
  await reinstate(env, facts);
  return forks;
}

async function refuseWhileBusy(env: SessionEnv, session: Session): Promise<void> {
  if (env.trace !== null) {
    try { assertTraceIdle(env.trace.store, sessionPrefix(session.id)); }
    catch { throw new SessionConflict("turn_running", "a trace writer is still active; wait for it to close before deleting its session"); }
  }
  if ((await deletionRecords(afterId => env.uow.browserAutomation.list("capture", session.id, 200, afterId))).some(record => record.kind === "capture" && (record.nativeRelease !== "released" || record.state.phase !== "cleaned" && record.state.phase !== "ready" && record.state.phase !== "discarded"))) throw new SessionConflict(AiErrorCode.VersionConflict, "reconcile browser capture staging and native buffer release before deleting this session");
  if ((await deletionRecords(afterId => env.uow.browserAutomation.list("page", session.id, 200, afterId))).some(record => record.kind === "page" && record.cleanup.phase !== "confirmed")) throw new SessionConflict(AiErrorCode.VersionConflict, "confirm exact native browser page cleanup before deleting this session");
  if ((await deletionRecords(afterId => env.uow.computerAutomation.list("capture", session.id, 200, afterId))).some(record => record.kind === "capture" && (record.nativeRelease !== "released" || record.state.phase !== "cleaned" && record.state.phase !== "ready" && record.state.phase !== "discarded"))) throw new SessionConflict(AiErrorCode.VersionConflict, "reconcile computer capture staging and native buffer release before deleting this session");
  if (await env.uow.automationRuns.hasActive(session.id) || await env.uow.automationArtifacts.hasPending(session.id)) throw new SessionConflict(AiErrorCode.VersionConflict, "cancel active automation and reconcile artifact staging before deleting this session");
  if (session.state === SessionState.Suspended) {
    throw new SessionConflict("session_state", "cancel the waiting turn before deleting its session");
  }
  if (await env.uow.turns.inFlight(session.id)) {
    throw new SessionConflict("turn_running", "a turn is still in flight; cancel it before deleting its session");
  }
}

export async function deleteSession(env: SessionEnv, input: DeleteSessionInput): Promise<DeleteSessionOutput> {
  const observed = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Admin });
  const observedTree = [observed, ...await startedBy(env, observed)];
  const ids = observedTree.map(row => row.id).sort();
  // Child creation and turn admission hold their session/parent row. Acquire every
  // deletion row in one deterministic order, then rediscover the tree under locks.
  const locked = new Map<string, Session>();
  for (const id of ids) {
    const row = await env.uow.sessions.get(id, { lock: true });
    if (row === null) throw new SessionConflict(AiErrorCode.VersionConflict, "session tree changed; retry deletion");
    locked.set(id, row);
  }
  const session = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.Admin });
  const started = await startedBy(env, session);
  const currentIds = [session.id, ...started.map(row => row.id)].sort();
  if (currentIds.length !== ids.length || currentIds.some((id, index) => id !== ids[index])) throw new SessionConflict(AiErrorCode.VersionConflict, "session tree changed; retry deletion");
  for (const id of ids) await refuseWhileBusy(env, locked.get(id)!);
  let forks = 0;
  const fileBlobs: SessionFileBlob[] = [];
  for (const gone of [...[...started].reverse(), session]) {
    await retireSessionId(env, gone.id);
    await queueSessionTraceCleanup(env, gone.id);
    forks += await deleteWithFacts(env, gone.id, fileBlobs);
  }
  await queueSessionFileBlobCleanup(env, fileBlobs);
  emitSessionEnd(env, session, { reason: "deleted", fromState: session.state, toState: null });
  for (const gone of [session, ...started]) {
    cancelFactsJobsOf(gone.id);
    cancelTitleJobsOf(gone.id);
  }
  const prefixes = env.trace !== null ? [session, ...started].map((gone) => sessionPrefix(gone.id)) : [];
  return { deleted: true, forksDetached: forks, tracePrefixes: prefixes, fileBlobs, deletedSessionIds: [session.id, ...started.map((child) => child.id)] };
}
