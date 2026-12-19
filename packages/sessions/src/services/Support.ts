/**
 * What most session operations share: the environment they run in, finding a session for a caller, and the state rules.
 *
 * An operation is `async function verb(env, input): Promise<Output>`, where input and output are one plain value each, so
 * a controller passes the request in and renders the result out. Operations use the repositories of the unit of work and
 * **never commit**: the unit of work is the caller's, and so is the transaction around the request. (`generate`, which
 * outlives a request, commits through the journal and is the one exception.)
 */

import { isDeepStrictEqual } from "node:util";
import type { IWorkspaceProbe } from "../Separators";

import { AiHarnessRegistry, type HookDispatcher, type IPromptSource } from "@agent-harness/agent";
import { type AiCaller, newId, ProjectRole, systemClock, type Clock, type AiClient } from "@agent-harness/core";
import { jsonCopy } from "@agent-harness/core/JsonCopy";
import { allowed, OWNER_ONLY, SessionAction } from "../Access";
import type { IAccessPolicy, SessionMembership } from "../Access";
import type { IAgentSource } from "../Agents";
import type { IAgentCatalog } from "../AgentCatalog";
import { SessionConflict, SessionForbidden, SessionNotFound, SessionRefused } from "../Errors";
import type { FileExtractors } from "../files/Extractor";
import type { ISecretRedactor, ISecretStore } from "../secrets/SecretStore";
import type { IFileStore } from "../files/FileStore";
import type { QueueEvent } from "../Events";
import type { ICommandGate } from "../Commands";
import type { ITurnFeed } from "../Feed";
import { graphAspectsSet, graphKind, sessionGraphKindProblems } from "../graphs";
import type { MemoryEmbedding, MemorySearchHost } from "../MemoryQuery";
import type {
  Session,
  SessionConfig,
  SessionRequest,
  SessionRuntime,
  SessionState,
  SessionTimeline,
} from "../records";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import type { TraceSettings } from "../Trace";
import type { TurnWakeups } from "../Wakeups";
import type { ITaskFolderMaker } from "./TaskFolderMaker";
import type { IDelegateLifecycle } from "./DelegateLifecycle";

/**
 * What an operation runs with. The unit of work is the caller's, and so is its transaction. `agents` is what the
 * operations that run the loop (`generate`, `regenerate`, `edit`) ask for the agent of a turn; the rest never need it.
 */
export type SessionEnv = {
  readonly uow: ISessionUnitOfWork;
  readonly clock: Clock;
  readonly agents: IAgentSource | null;
  /** Where bind finds an agent by id (the host reads its `agents` registry); null or absent: no catalog, no agent can be bound. */
  readonly agentCatalog?: IAgentCatalog | null;
  /** The harness names this deployment has. */
  readonly harnesses: AiHarnessRegistry;
  /** Where a turn's full event log goes; null keeps no trace. */
  readonly trace: TraceSettings | null;
  /** Where the bytes of attachments live (the host reads it from the `files` seam at each use); null: no file store, attachments are refused. */
  readonly files: IFileStore | null;
  /** The extractors that turn attached documents into text units (the host reads them from the `extractors` seam at each use); null: nothing is extracted. */
  readonly extractors: FileExtractors | null;
  /** How a secret reference is resolved (the host reads it from the `secrets` seam at each use); null: none. */
  readonly secrets: ISecretStore | null;
  /** Scrubs the values the secret store resolved from the text that leaves a turn (the feed, the trace, the screen, tool results); null: nothing is scrubbed. */
  readonly redactor: ISecretRedactor | null;
  /** How often a running turn looks for a cancel that was asked for from another process. */
  readonly cancelPollSeconds: number;
  /** Days an operation attempt keeps its `features` (default `DEFAULT_OPERATION_RETENTION_DAYS`); 0 keeps none. */
  readonly operationRetention?: number;
  /** How often a running turn notes that it is alive; 0 turns the beat off. */
  readonly heartbeatSeconds: number;
  /** Where a turn's events go for readers other than its request; null publishes nowhere. */
  readonly feed: ITurnFeed | null;
  /** This process's running turns, to be told to look now for what was asked of them elsewhere; null: poll only. */
  readonly wakeups: TurnWakeups | null;
  /** Who may view, run and administer a session: its owner, until the platform says more. */
  readonly access: IAccessPolicy;
  /**
   * What screens free text before it is stored in a turn's `causeDetail` (a host's PII screen); null: free text in a
   * cause's detail is dropped, and only its structured fields are kept.
   */
  readonly screen: ((text: string) => string) | null;
  /** Scrubs look-alike secrets from issue text a delegate is given or leaves (the host's pattern scrubber); null: none. */
  readonly scrubText?: ((text: string) => string) | null;
  /** The hooks of this deployment, shared by every turn (`docs/HOOKS.md`): each turn's agent runs them before its own; null: none. */
  readonly hooks: HookDispatcher | null;
  /** Makes the task folder a delegate's `task_folder` asks for (the host's create path); null or left out: such a call is refused. */
  readonly taskFolders?: ITaskFolderMaker | null;
  /** Plugin-owned delegation lifecycle boundary (e.g. Task Board): prepares briefs/labels, runs start/settle transitions in the owning transaction, and derives job result notes. */
  readonly delegateLifecycle?: IDelegateLifecycle | null;
  /** Reads the git folders a session reaches and their branches at a turn's start (the host's, over `GitReader`), for the `folder_added` and `branch_changed` separators; null or left out: none are told. */
  readonly workspaceProbe?: IWorkspaceProbe | null;
  /** The model client for the session side's own calls (a memory search embeds its query's text); null: full text only. */
  readonly client: AiClient | null;
  /**
   * Where the prompts of `config/prompts` come from, for the operations the session side runs outside an agent (the memory
   * resolution's judge, the title, facts and turn summary made after a turn of a harness with no graph). Precedence, as in
   * an agent: the operation's own setting, then this, then the built-in. Null: settings and built-ins only.
   */
  readonly prompts?: IPromptSource | null;
  /** What a turn's recall searches with; null: full text, with `client`, and the default timeout. */
  readonly memory: MemorySearchHost | null;
  /**
   * The embedding model of session search: when set, the journal queues each turn edge and each turn summary it writes for
   * embedding with it (`embedding_jobs`); null: nothing is queued. Nothing in a turn calls an embedding model: it only enqueues.
   *
   * It is not a second setting: `createSessionEnv` fills it from `memory.embedding` when it is not given, and
   * `sessionEmbeddingOf` reads whichever of the two is set, so one embedding drives facts, edges and summaries.
   */
  readonly searchEmbedding: MemoryEmbedding | null;
  /** Told of each queued request a drain finds past its `expiresAt` and expires, in the drain's own transaction. */
  readonly onRequestExpired: ((session: Session, request: SessionRequest) => Promise<void>) | null;
  /** Told of what the queue editor does (an edit lease taken or ended, a message promoted or edited), after it is stored; null: nobody is told. */
  readonly onQueueEvent: ((event: QueueEvent) => void) | null;
  /** Told of the `pending` turn a job's delivery made (a new turn or a continuation), after the delivery committed, so the host runs it at once; null: nobody runs it here (a worker or the queue drain does). */
  readonly onTurnPending: ((turnId: string) => void) | null;
  /** What a message that asks for it (`expandCommands`) is looked up in for a `/name` (the host reads the `commands` registry); null: no commands, a slash is text. */
  readonly commands: ICommandGate | null;
  /** This process's name: the `workerId` its background jobs carry, so a sweep can tell the jobs of a worker that is gone. */
  readonly worker: string;
  /**
   * A unit of work on a connection of its own, for what a running turn does beside its own transaction (a background job
   * writes its start and its end while the turn's journal commits on `uow`). Null: the jobs share `uow` and commit through it,
   * which is only right where there is one writer anyway (a test on an in-memory database).
   *
   * **Not for SQLite in one process.** A second connection in the same process contends with the first on a synchronous driver:
   * a waiting connection blocks the only thread that could let the other finish, and without waiting the first one fails with
   * `SQLITE_BUSY_SNAPSHOT`. On SQLite leave this null (one connection per process, shared units); use a separate connection
   * per unit only on a database with an async driver (Postgres). docs/SQLITE.md has the rules.
   */
  readonly openUnit: (() => ISessionUnitOfWork) | null;
};

/**
 * A `SessionEnv` from its unit of work and the settings that differ from the defaults: the UNIT-path factory (no kernel: a file
 * or memory unit, a manual clock, every member given by value). A deployment that boots a kernel asks the host
 * (`packages/host`, `docs/HOST.md`), whose env reads its members from the registries and seams at each use; a guard
 * (`invariants.feature`) lists the files that may call this.
 */
export function createSessionEnv(init: Partial<SessionEnv> & Pick<SessionEnv, "uow">): SessionEnv {
  const env: SessionEnv = {
    clock: systemClock,
    agents: null,
    harnesses: AiHarnessRegistry.default(),
    trace: null,
    files: null,
    extractors: null,
    secrets: null,
    redactor: null,
    cancelPollSeconds: 2.0,
    heartbeatSeconds: 15.0,
    feed: null,
    wakeups: null,
    access: OWNER_ONLY,
    screen: null,
    hooks: null,
    client: null,
    memory: null,
    onRequestExpired: null,
    onQueueEvent: null,
    onTurnPending: null,
    commands: null,
    searchEmbedding: null,
    worker: `proc-${newId().slice(0, 8)}`,
    openUnit: null,
    ...init,
  };
  // one embedding: whichever of the two was given feeds the other
  const embedding = sessionEmbeddingOf(env);
  if (embedding === null) {
    return env;
  }
  return {
    ...env,
    searchEmbedding: env.searchEmbedding ?? embedding,
    memory: { ...(env.memory ?? {}), embedding: env.memory?.embedding ?? embedding },
  };
}

/** The embedding of the environment: the search embedding, else the memory's. One model queues facts, turn edges and summaries. */
export function sessionEmbeddingOf(env: Pick<SessionEnv, "searchEmbedding" | "memory">): MemoryEmbedding | null {
  return env.searchEmbedding ?? env.memory?.embedding ?? null;
}

/** `env` with `embedding` as its one embedding (search and memory alike), for a host that changes its model; null removes it. */
export function withSessionEmbedding(env: SessionEnv, embedding: MemoryEmbedding | null): SessionEnv {
  return {
    ...env,
    searchEmbedding: embedding,
    memory: env.memory === null && embedding === null ? null : { ...(env.memory ?? {}), embedding },
  };
}

/**
 * The session, when the access policy lets the caller do `action` to it, or `SessionNotFound`. A session the caller may
 * not use is not found, so its existence is not leaked; a caller who may view it and not `action` it is told so
 * (`SessionForbidden`): they know it exists.
 *
 * `lock: true` holds it until the unit of work ends: one operation at a time per session.
 */
export async function loadSession(
  env: SessionEnv,
  sessionId: string,
  caller: AiCaller,
  options: { readonly lock?: boolean; readonly action?: SessionAction } = {},
): Promise<Session> {
  const action = options.action ?? SessionAction.View;
  const found = await env.uow.sessions.get(sessionId, { lock: options.lock ?? false });
  if (found === null || !(await mayView(env, caller, found))) {
    throw new SessionNotFound("session_not_found", `no session ${sessionId}`);
  }
  if (action !== SessionAction.View && !(await sessionAccess(env, caller, found, action))) {
    throw new SessionForbidden("session_forbidden", `you may view this session but not ${action} it`);
  }
  return found;
}

/** The session type of a sub-agent's session (`SessionSubAgents.ts`). */
const SUBAGENT_TYPE = "subagent";

/**
 * The project a session is bound to and the caller's role in it (the project owner is `owner`, else the caller's row in the project's
 * people), or null when the session is bound to none or the project is gone or of another tenant. Read once per decision.
 */
async function membershipOf(env: Pick<SessionEnv, "uow">, caller: AiCaller, session: Session): Promise<SessionMembership | null> {
  const binding = await env.uow.sessionProjects.get(session.id);
  if (binding === null) {
    return null;
  }
  const project = await env.uow.projects.get(session.tenant, binding.projectId);
  if (project === null) {
    return null;
  }
  if (project.ownerId === caller.id) {
    return { projectId: project.id, role: ProjectRole.Owner };
  }
  const people = await env.uow.projectPeople.list(project.id);
  return { projectId: project.id, role: people.find((one) => one.person === caller.id)?.role ?? null };
}

/** One session, one action, against the policy: its `...In` check with the project membership when it has one, else the plain check. */
async function decide(env: Pick<SessionEnv, "uow" | "access">, caller: AiCaller, session: Session, action: SessionAction): Promise<boolean> {
  const policy = env.access;
  const hasIn =
    action === SessionAction.View
      ? policy.canViewIn !== undefined
      : action === SessionAction.Run
        ? policy.canRunIn !== undefined
        : policy.canAdminIn !== undefined;
  if (!hasIn) {
    return allowed(policy, caller, session, action);
  }
  const membership = await membershipOf(env, caller, session);
  switch (action) {
    case SessionAction.View:
      return policy.canViewIn?.(caller, session, membership) ?? false;
    case SessionAction.Run:
      return policy.canRunIn?.(caller, session, membership) ?? false;
    default:
      return policy.canAdminIn?.(caller, session, membership) ?? false;
  }
}

/**
 * Whether the caller may do `action` to the session: the ONLY place that asks the policy about one session (a guard forbids a direct
 * `access.canView(` elsewhere), so a read, a watch and a listing cannot disagree. It reads the session's project binding and the
 * caller's role once per call, and asks the policy's `canViewIn` / `canRunIn` / `canAdminIn` when it has them, else `canView` / `canRun` /
 * `canAdmin`. For a sub-agent's session the caller also may view what they may view of the session that started it (a child is read by
 * whoever reads its parent): a sub-agent follows its root, up to 16 levels, for `View` only. A session of another type that merely has a
 * parent is lineage, not access.
 */
export async function sessionAccess(env: Pick<SessionEnv, "uow" | "access">, caller: AiCaller, session: Session, action: SessionAction): Promise<boolean> {
  let current = session;
  for (let depth = 0; depth < 16; depth += 1) {
    if (await decide(env, caller, current, action)) {
      return true;
    }
    if (action !== SessionAction.View || current.sessionType !== SUBAGENT_TYPE || current.parentSessionId === null) {
      return false;
    }
    const parent = await env.uow.sessions.get(current.parentSessionId);
    if (parent === null) {
      return false;
    }
    current = parent;
  }
  return false;
}

async function mayView(env: SessionEnv, caller: AiCaller, session: Session): Promise<boolean> {
  return await sessionAccess(env, caller, session, SessionAction.View);
}

/** Refuse `action` unless the session is in one of `allowedStates`: the wiki's table of what a suspended or closed session refuses, in one place. */
export function requireState(session: Session, allowedStates: readonly SessionState[], action: string): void {
  if (!allowedStates.includes(session.state)) {
    throw new SessionConflict(
      "session_state",
      `cannot ${action} while the session is ${session.state}; it must be ${allowedStates.join(", ")}`,
    );
  }
}

/** The session's timeline: the one named, or its active one. A timeline of another session is not found. */
export async function timelineOf(
  env: SessionEnv,
  session: Session,
  timelineId: string | null | undefined,
): Promise<SessionTimeline> {
  const wanted = timelineId ?? session.activeTimelineId;
  const found = wanted !== null && wanted !== undefined ? await env.uow.timelines.get(wanted) : null;
  if (found === null || found.sessionId !== session.id) {
    throw new SessionNotFound("timeline_not_found", "that timeline is not a branch of this session");
  }
  return found;
}

/** Refuse a harness this deployment does not have, listing the ones it does. */
export function requireHarness(env: SessionEnv, runtime: SessionRuntime | null | undefined): void {
  requireHarnessName(env, runtime?.harness);
}

/** Refuse a harness name (a session's own, `SessionConfig.harness`, or a type's) this deployment does not have. Null or absent: nothing to check. */
export function requireHarnessName(env: SessionEnv, name: string | null | undefined): void {
  if (name !== null && name !== undefined && !env.harnesses.has(name)) {
    throw new SessionRefused("unknown_harness", `no harness '${name}': this deployment has ${env.harnesses.names().join(", ")}`);
  }
}

/**
 * Refuse `operations` settings the type's session graph does not read, naming what is wrong. A type with no runtime has no
 * session graph, so it reads those of title, memory, summaries and catalogue (the aspects a graph decides on) none; a
 * runtime naming a kind nobody registered is refused too.
 */
export function requireGraphSettings(runtime: SessionRuntime | null | undefined, config: SessionConfig): void {
  if (runtime === null || runtime === undefined) {
    const set: string[] = graphAspectsSet(config);
    if (set.length > 0) {
      throw new SessionRefused(
        "session_graph_required",
        `${set.sort().join(", ")} need the type to say which session graph it is`,
      );
    }
    return;
  }
  const kind = graphKind(runtime.graph);
  if (kind === null) {
    throw new SessionRefused("unknown_session_graph", `no session graph '${runtime.graph}'`);
  }
  const problems = sessionGraphKindProblems(kind, config);
  if (problems.length > 0) {
    throw new SessionRefused("graph_setting_not_allowed", problems.join("; "));
  }
}

/**
 * Refuse an input that breaks its own shape (a limit out of range, an empty name): what Python's frozen input models
 * refuse on construction. `SessionRefused`, code `invalid_input`, so a controller maps it like every other refusal.
 */
export function requireInput(ok: boolean, message: string): void {
  if (!ok) {
    throw new SessionRefused("invalid_input", message);
  }
}

/** An integer in `[min, max]` (no upper bound when `max` is left out). */
export function requireIntRange(name: string, value: number, min: number, max: number = Number.POSITIVE_INFINITY): void {
  requireInput(Number.isInteger(value) && value >= min && value <= max, `${name} must be an integer from ${min}${Number.isFinite(max) ? ` to ${max}` : ""}`);
}

/** A string with at least one character, when one is given. */
export function requireNonEmpty(name: string, value: string | null | undefined): void {
  requireInput(value === null || value === undefined || value.length > 0, `${name} must not be empty`);
}

/** Whether two sparse values set the same things (compared as plain data, so what is left out, defaults and key order do not count). */
export function sameSets(left: unknown, right: unknown): boolean {
  return isDeepStrictEqual(jsonCopy(left ?? null), jsonCopy(right ?? null));
}
