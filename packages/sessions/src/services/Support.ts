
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
import type { SelfEditCandidatePlugins } from "../selfedit/Execution";
import type { TraceSettings } from "../Trace";
import type { TurnWakeups } from "../Wakeups";
import type { FactsJobInput } from "./SessionFactsJob";
import type { TitleJobInput } from "./SessionTitleJob";
import type { ITaskFolderMaker } from "./TaskFolderMaker";
import type { AssignmentLifecycle, IDelegateLifecycle } from "./AssignmentLifecycle";
import type { TurnWorkflowFor } from "./TurnWorkflow";

export type SessionEnv = {
  readonly uow: ISessionUnitOfWork;
  readonly clock: Clock;
  readonly agents: IAgentSource | null;
  readonly agentCatalog?: IAgentCatalog | null;
  readonly turnWorkflow?: TurnWorkflowFor | undefined;
  readonly projectTitleForSession?: ((session: Session) => boolean) | undefined;
  readonly harnesses: AiHarnessRegistry;
  readonly trace: TraceSettings | null;
  readonly files: IFileStore | null;
  readonly extractors: FileExtractors | null;
  readonly secrets: ISecretStore | null;
  readonly redactor: ISecretRedactor | null;
  readonly cancelPollSeconds: number;
  readonly operationRetention?: number;
  readonly heartbeatSeconds: number;
  readonly feed: ITurnFeed | null;
  readonly wakeups: TurnWakeups | null;
  readonly access: IAccessPolicy;
  readonly screen: ((text: string) => string) | null;
  readonly scrubText?: ((text: string) => string) | null;
  readonly hooks: HookDispatcher | null;
  readonly taskFolders?: ITaskFolderMaker | null;
  readonly assignmentLifecycle?: AssignmentLifecycle | null;
  /** @deprecated Use assignmentLifecycle. */
  readonly delegateLifecycle?: IDelegateLifecycle | null;
  readonly workspaceProbe?: IWorkspaceProbe | null;
  readonly client: AiClient | null;
  readonly prompts?: IPromptSource | null;
  readonly memory: MemorySearchHost | null;
  readonly searchEmbedding: MemoryEmbedding | null;
  readonly onRequestExpired: ((session: Session, request: SessionRequest) => Promise<void>) | null;
  readonly onQueueEvent: ((event: QueueEvent) => void) | null;
  readonly onTurnPending: ((turnId: string) => void) | null;
  /** Set by the host: launches a due checkpoint job detached, in a unit of its own. Unset: no checkpoint starts. */
  readonly startCheckpoint?: ((input: { readonly caller: AiCaller; readonly sessionId: string }) => void) | undefined;
  /** Set by the host: launches the post-turn operations job of a saved turn detached, in a unit of its own. Unset: post-turn operations do not run. */
  readonly startFacts?: ((input: FactsJobInput) => void) | undefined;
  /** Set by the host: launches the automatic session title job detached, in parallel with turn generation. Unset: no parallel title job starts. */
  readonly startTitle?: ((input: TitleJobInput) => void) | undefined;
  readonly commands: ICommandGate | null;
  readonly worker: string;
  /** Set by the host runtime: candidate plugin rows injected into isolated self-edit child processes. */
  readonly selfEditCandidatePlugins?: SelfEditCandidatePlugins | undefined;
  /** Dedicated child transaction owner, also on drivers with serialized leases. */
  readonly openAssignmentUnit?: () => ISessionUnitOfWork;
  readonly openUnit: (() => ISessionUnitOfWork) | null;
};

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

export function sessionEmbeddingOf(env: Pick<SessionEnv, "searchEmbedding" | "memory">): MemoryEmbedding | null {
  return env.searchEmbedding ?? env.memory?.embedding ?? null;
}

export function withSessionEmbedding(env: SessionEnv, embedding: MemoryEmbedding | null): SessionEnv {
  return {
    ...env,
    searchEmbedding: embedding,
    memory: env.memory === null && embedding === null ? null : { ...(env.memory ?? {}), embedding },
  };
}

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

const SUBAGENT_TYPE = "subagent";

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

export function requireState(session: Session, allowedStates: readonly SessionState[], action: string): void {
  if (!allowedStates.includes(session.state)) {
    throw new SessionConflict(
      "session_state",
      `cannot ${action} while the session is ${session.state}; it must be ${allowedStates.join(", ")}`,
    );
  }
}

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

export function requireHarness(env: SessionEnv, runtime: SessionRuntime | null | undefined): void {
  requireHarnessName(env, runtime?.harness);
}

export function requireHarnessName(env: SessionEnv, name: string | null | undefined): void {
  if (name !== null && name !== undefined && !env.harnesses.has(name)) {
    throw new SessionRefused("unknown_harness", `no harness '${name}': this deployment has ${env.harnesses.names().join(", ")}`);
  }
}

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

export function requireInput(ok: boolean, message: string): void {
  if (!ok) {
    throw new SessionRefused("invalid_input", message);
  }
}

export function requireIntRange(name: string, value: number, min: number, max: number = Number.POSITIVE_INFINITY): void {
  requireInput(Number.isInteger(value) && value >= min && value <= max, `${name} must be an integer from ${min}${Number.isFinite(max) ? ` to ${max}` : ""}`);
}

export function requireNonEmpty(name: string, value: string | null | undefined): void {
  requireInput(value === null || value === undefined || value.length > 0, `${name} must not be empty`);
}

export function sameSets(left: unknown, right: unknown): boolean {
  return isDeepStrictEqual(jsonCopy(left ?? null), jsonCopy(right ?? null));
}

/** Wakes the turn's heartbeat once the transaction that changed its answers, steers or cancel mark has committed, so the row it reads is visible. */
export function wakeTurnAfterCommit(env: SessionEnv, turnId: string): void {
  if (env.wakeups === null) {
    return;
  }
  const wakeups = env.wakeups;
  const wake = (): void => {
    wakeups.poke(turnId);
  };
  if (env.uow.afterCommit === undefined) {
    wake();
  } else {
    env.uow.afterCommit(wake);
  }
}
