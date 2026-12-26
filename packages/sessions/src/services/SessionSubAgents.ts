
import type { AiAgent } from "@agent-harness/agent/Agent";
import type { AiDelegate, AiDelegateRun, IAiDelegateRunner } from "@agent-harness/agent/Delegates";
import { type AiSlot, AiDelegateRefused, DELEGATE_TREE_FULL_CODE, delegateSlotsOf, isTreeFull, logDelegateDone, logDelegateWait, maxLiveSubagentsPerTree, treeFullMessage, treeSlots } from "@agent-harness/agent";
import { aiAgentResponseOutputText, type IAiToolRuntime, AiToolAccess } from "@agent-harness/agent";
import { AiAgentConfigSchema, resolveApprovalSettings } from "@agent-harness/agent/records/AgentConfig";
import type { AiApprover } from "@agent-harness/agent/tools/Approval";
import { aiPermissionSettingsInherited, type AiPermissionSettings } from "@agent-harness/agent";
import { type AiCaller, AiCallerSchema } from "@agent-harness/core/Caller";
import { SessionAction, visibilityNothing } from "../Access";
import { AgentRole, AiErrorCode, AiRole, HARNESS_NAME, aiMessageText, delegateState } from "@agent-harness/core";
import type { DelegateState, DelegateStateCause } from "@agent-harness/core";
import { type AgentForOptions, type BuiltAgent, type IAgentSource, StaticAgentSource, isBuiltAgent } from "../Agents";
import { SessionNotFound } from "../Errors";
import { emitDelegateDelivery, emitSubagentStart } from "../Hooks";
import { reasoningOf } from "../Separators";
import { subAgentExecutionOf, subAgentRequestMetadata } from "../SubAgentExecution";
import type { SubAgentExecutionDetails } from "@agent-harness/protocol";
import { defaultClient } from "@agent-harness/core/bindings/Defaults";
import { CHILD_REASONING_OVERRIDE_LABEL, childReasoningSelection } from "./ChildReasoning";
import { AiTurnOutcome, HookEvent } from "@agent-harness/agent";
import { DELEGATED_BY_CALL, type Session, type SessionConfig, type SessionTurnState, newSessionProject, newSessionSettings, newSessionType, referencePathsOf } from "../records";
import type { ISessionUnitOfWork } from "../repositories/UnitOfWork";
import { requestCancel } from "./SessionCancel";
import { EscalatingApprover, cancelApprovalsOf, chainOf, isEscalating } from "./SessionApprovals";
import { catalogEntryOf } from "./SessionAgentBinding";
import { createSession } from "./Sessions";
import { makeDelegateTaskFolder } from "./TaskFolderMaker";
import type { executeTurn, startTurn } from "./SessionTurns";
import { sessionConfigOf } from "./SessionSettings";
import { sessionUsage } from "../repositories/Turns";
import { withLayerPermissions } from "../Runtime";
import type { DelegatePreparedRun } from "./DelegateLifecycle";
import { type SessionEnv, loadSession, requireInput } from "./Support";

export const SUBAGENT_SESSION_TYPE = "subagent";
export const SUBAGENT_TIME_LIMIT_REACHED_LABEL = "subagent_time_limit_reached";

const TITLE_TASK_CHARS = 60;

export async function ensureSubAgentSessionType(uow: ISessionUnitOfWork): Promise<void> {
  await uow.sessionTypes.ensure(
    newSessionType({
      code: SUBAGENT_SESSION_TYPE,
      name: "Sub-agent",
      description: "The session a delegate of another agent runs in: linked to the lead's turn and call.",
    }),
  );
}

/** Live child session id to the root session of its task tree; an entry lives while its child runs. */
const treeRootOf = new Map<string, string>();

type TreeLink = { childId: string | null };

class DelegateAgentSource extends StaticAgentSource {
  constructor(agent: AiAgent, approver: AiApprover | null) {
    super((_session, config, commit) => {
      const own = agent.withCommit(commit).withPermissions(aiPermissionSettingsInherited(config.agent?.permissions ?? {}, agent.settings.permissions));
      if (approver !== null) {
        own.approveWith(approver);
      }
      return own;
    });
  }
}

class CatalogDelegateSource implements IAgentSource {
  constructor(
    private readonly inner: IAgentSource,
    private readonly approver: AiApprover | null,
  ) {}

  async agentFor(session: Session, config: SessionConfig, options: AgentForOptions): Promise<AiAgent | BuiltAgent> {
    const built = await this.inner.agentFor(session, config, options);
    const original = isBuiltAgent(built) ? built.agent : built;
    const permissions = aiPermissionSettingsInherited(config.agent?.permissions ?? {}, withLayerPermissions(original.settings, config).permissions);
    const agent = original.withPermissions(permissions);
    if (this.approver !== null) {
      agent.approveWith(this.approver);
    }
    return isBuiltAgent(built) ? { ...built, agent } : agent;
  }
}

export type SubAgentTurns = { readonly startTurn: typeof startTurn; readonly executeTurn: typeof executeTurn };

export interface TrustedDelegateToolBoundary {
  readonly runtime: IAiToolRuntime;
  readonly permissions: AiPermissionSettings;
  readonly autoApprove?: AiToolAccess | null;
  readonly tools?: readonly string[];
  readonly skills?: boolean;
  readonly clientQuestions?: boolean;
  validate(): Promise<void>;
  validateInUnit?(env: SessionEnv): Promise<void>;
}

export interface TrustedDelegateBinding extends TrustedDelegateToolBoundary {
  readonly projectId: string;
  readonly workspaceId: string;
  readonly issueId: string;
  readonly jobId?: string | null;
  beforeExecute(input: { readonly env: SessionEnv; readonly child: Session; readonly childTurnId: string }): Promise<void>;
  afterCommit(): void | Promise<void>;
}

class ScopedDelegateSource implements IAgentSource {
  constructor(private readonly inner: IAgentSource, private readonly scope: TrustedDelegateToolBoundary, private readonly env: SessionEnv) {}
  async agentFor(session: Session, config: SessionConfig, options: AgentForOptions): Promise<AiAgent | BuiltAgent> {
    if (this.scope.validateInUnit) await this.scope.validateInUnit(this.env); else await this.scope.validate();
    const built = await this.inner.agentFor(session, config, options);
    const original = isBuiltAgent(built) ? built.agent : built;
    if (original.harness.name !== HARNESS_NAME) throw new Error("Scoped children require the internal tool boundary");
    const agent = original.withToolRuntime(this.scope.runtime, this.scope);
    return isBuiltAgent(built) ? { ...built, agent } : agent;
  }
}

/**
 * Let the event loop turn once. The storage driver is synchronous, so every await of a delegate start is a microtask:
 * N children that start together would run as one busy stretch of the main thread (1 s at N = 4). A timer turn is used,
 * not setImmediate: the host timers (loop lag, leases, turn loops) only run between timer turns. Call it only between
 * whole units of work: no open transaction of the caller and no lease held.
 */
const yieldToLoop = (): Promise<void> => new Promise((done) => setTimeout(done, 0));

/**
 * Gap between the starts of the child turns of one host, in ms. The yield above lets the loop turn, but N timers set
 * together fire together, so the builds of the N child agents (about 75 ms of synchronous work each) ran back to back
 * as one stretch of N x 75 ms. Each child takes the next free slot, one gap after the previous one.
 */
export const CHILD_START_GAP_MS = 40;
let nextChildStartAt = 0;

/** The next free start slot (a time in ms) for a child that is ready at `now`; the slot after it is one gap later. */
export function takeChildStartSlot(now: number, nextFree: number, gapMs: number = CHILD_START_GAP_MS): { readonly at: number; readonly nextFree: number } {
  const at = Math.max(now, nextFree);
  return { at, nextFree: at + gapMs };
}

const staggerChildStart = (): Promise<void> => {
  const now = Date.now();
  const taken = takeChildStartSlot(now, nextChildStartAt);
  nextChildStartAt = taken.nextFree;
  return new Promise((done) => setTimeout(done, taken.at - now));
};

export class SessionDelegateRunner implements IAiDelegateRunner {
  constructor(
    private readonly env: SessionEnv,
    private readonly turns: SubAgentTurns,
    private readonly parentSessionId: string,
    private readonly parentTurnId: string | null,
    private readonly explicit: AiApprover | null = null,
    private readonly permissions: AiPermissionSettings = {},
    private readonly binding?: TrustedDelegateBinding,
    private readonly toolBoundary?: TrustedDelegateToolBoundary,
    private readonly harnessOverride?: string,
  ) {}

  /**
   * The per-tree cap: reserve one place in the task tree of the parent before the child exists.
   * The reserve call is synchronous and follows the root lookup with no await between, so a burst cannot pass the cap.
   */
  async run(input: Parameters<IAiDelegateRunner["run"]>[0]): Promise<AiDelegateRun> {
    await yieldToLoop();
    const rootId = treeRootOf.get(this.parentSessionId) ?? (await this.resolveRoot());
    const taken = treeSlots.reserve(rootId, maxLiveSubagentsPerTree());
    if (isTreeFull(taken)) {
      throw new AiDelegateRefused(DELEGATE_TREE_FULL_CODE, treeFullMessage(taken));
    }
    const tree: TreeLink = { childId: null };
    try {
      return await this.runInTree(input, rootId, tree);
    } finally {
      if (tree.childId !== null) treeRootOf.delete(tree.childId);
      taken.release();
    }
  }

  /** A read-only walk up the parents. It ends its transaction: the scoped boundary reads through a second connection next. */
  private async resolveRoot(): Promise<string> {
    try {
      return await this.walkToRoot();
    } finally {
      await this.env.uow.commit();
    }
  }

  private async walkToRoot(): Promise<string> {
    let id = this.parentSessionId;
    const seen = new Set<string>();
    while (!seen.has(id)) {
      seen.add(id);
      const session = await this.env.uow.sessions.get(id);
      if (session === null || session.parentSessionId === null) return id;
      id = session.parentSessionId;
    }
    return id;
  }

  private async runInTree(input: Parameters<IAiDelegateRunner["run"]>[0], rootId: string, tree: TreeLink): Promise<AiDelegateRun> {
    const boundary = this.binding ?? this.toolBoundary;
    if (boundary) {
      if (input.signal?.aborted) throw new Error("Scoped child cancelled before creation");
      await boundary.validate();
    }
    const parent = await this.env.uow.sessions.get(this.parentSessionId);
    if (parent === null) {
      throw new SessionNotFound("session_not_found", `no session ${this.parentSessionId}`);
    }
    const caller: AiCaller = input.caller ?? AiCallerSchema.parse({ id: parent.ownerId });
    const parentTurn = this.parentTurnId === null ? null : await this.env.uow.turns.get(this.parentTurnId);
    const parentConfig = await sessionConfigOf(this.env, parent);
    const selection = input.delegate.selection;
    const parentHarness = selection?.harness ?? parentConfig.harness ?? parentTurn?.harness ?? HARNESS_NAME;
    if (input.harness !== undefined && (!selection || boundary || this.harnessOverride !== undefined)) {
      throw new AiDelegateRefused(AiErrorCode.InvalidInput, "harness: this delegate has a fixed harness");
    }
    const harness = boundary ? HARNESS_NAME : this.harnessOverride ?? input.harness ?? parentHarness;
    const inherit = this.harnessOverride === undefined && harness === parentHarness;
    if (input.harness !== undefined && !inherit && input.model === undefined) {
      throw new AiDelegateRefused(AiErrorCode.InvalidInput, "model: choose a model when changing harness");
    }
    const parentModel =
      (typeof parent.labels.model === "string" && parent.labels.model.trim() !== "" ? parent.labels.model.trim() : null) ?? parentTurn?.model ?? null;
    const parentReasoning =
      (typeof parent.labels.reasoning === "string" && parent.labels.reasoning.trim() !== "" ? parent.labels.reasoning.trim() : null) ??
      (parentTurn !== null ? reasoningOf(parentTurn.snapshot["settings"]) : null);
    const catalogId = input.delegate.agentId ?? null;
    const catalogEntry = catalogId === null ? null : await catalogEntryOf(this.env, catalogId);
    const { model: leadModel, reasoning: leadReasoning, generation: generationOverride } = await childReasoningSelection({
      model: input.model,
      reasoning: input.reasoning,
      parentModel,
      parentReasoning,
      inherit,
      ...(selection && harness !== HARNESS_NAME ? {
        validateNative: (model: string, effort?: string) => selection.validateNative(harness, model, effort),
      } : {}),
      defaultModel: catalogEntry?.definition.model ?? input.delegate.agent.defaults.model,
    }, this.env.client ?? defaultClient());
    if (input.taskFolder !== undefined) {
      const bound = await this.env.uow.sessionProjects.get(this.parentSessionId);
      await this.env.uow.commit();
      await makeDelegateTaskFolder(this.env.taskFolders, caller, bound, input.taskFolder, this.parentSessionId);
    }
    const lent = isEscalating(this.explicit) ? null : this.explicit;
    const delegateApprovals = resolveApprovalSettings(input.delegate.agent.settings.approvals);
    const escalating =
      lent === null && input.delegate.agent.approver === null
        ? new EscalatingApprover(this.env, {
            callerId: caller.id,
            timeoutSeconds: delegateApprovals.approvalTimeout,
            ...(delegateApprovals.askTimeout === null ? {} : { askTimeoutSeconds: delegateApprovals.askTimeout }),
          })
        : null;
    const approver = lent ?? (escalating !== null ? escalating.approver : null);
    const unit = this.env.openUnit !== null ? this.env.openUnit() : this.env.uow;
    const own = unit !== this.env.uow;
    const useHostAgent = catalogId !== null || (this.harnessOverride !== undefined && boundary === undefined);
    let childEnv: SessionEnv = {
      ...this.env,
      uow: unit,
      agents: !useHostAgent || this.env.agents === null ? new DelegateAgentSource(input.delegate.agent, approver) : new CatalogDelegateSource(this.env.agents, approver),
    };
    if (boundary) childEnv = { ...childEnv, agents: new ScopedDelegateSource(childEnv.agents!, boundary, childEnv) };
    const scrub = this.env.scrubText ?? undefined;
    let prepared: DelegatePreparedRun | null = null;
    if (this.env.delegateLifecycle !== undefined && this.env.delegateLifecycle !== null) {
      try {
        prepared = await this.env.delegateLifecycle.prepare({
          uow: unit,
          parentSessionId: this.parentSessionId,
          parentTenant: parent.tenant,
          parentLabels: parent.labels,
          caller,
          delegate: input.delegate.name,
          task: input.task,
          issueNumber: input.issue,
          scopedIssueId: this.binding?.issueId,
          scrub,
          access: this.env.access,
          clock: this.env.clock,
        });
      } catch (error) {
        if (this.binding) {
          if (own) await unit.rollback();
          throw error;
        }
        console.warn(`delegate lifecycle prepare failed for ${input.delegate.name}: ${error instanceof Error ? error.message : String(error)}`);
      }
    } else if (this.binding) {
      if (own) await unit.rollback();
      throw new Error("Scoped child requires its job-owned issue");
    }
    let stop: (() => void) | null = null;
    let childId: string | null = null;
    let ran = false;
    let slot: AiSlot | null = null;
    try {
      await ensureSubAgentSessionType(unit);
      const baseLabels = prepared?.labels ?? parent.labels;
      const childLabels: Record<string, string> = { ...baseLabels };
      if (input.name) childLabels.subagent_name = input.name;
      else delete childLabels.subagent_name;
      delete childLabels[SUBAGENT_TIME_LIMIT_REACHED_LABEL];
      delete childLabels[CHILD_REASONING_OVERRIDE_LABEL];
      if (input.harness !== undefined || input.model !== undefined || input.reasoning !== undefined) {
        childLabels[CHILD_REASONING_OVERRIDE_LABEL] = "true";
      }
      if (!inherit) {
        delete childLabels.model;
        delete childLabels.reasoning;
      }
      if (leadModel !== null) {
        childLabels.model = leadModel;
      }
      if (leadReasoning !== null) {
        childLabels.reasoning = leadReasoning;
      } else {
        delete childLabels.reasoning;
      }
      const made = await createSession(childEnv, {
        caller,
        agentRef: catalogId ?? input.delegate.name,
        ...(catalogId === null ? {} : { agent: catalogId, agentRole: AgentRole.Delegate }),
        tenant: parent.tenant,
        sessionType: SUBAGENT_SESSION_TYPE,
        title: `${input.delegate.name}: ${input.task.slice(0, TITLE_TASK_CHARS)}`,
        trigger: "subagent",
        parentSessionId: this.parentSessionId,
        parentTurnId: this.parentTurnId,
        parentCallId: input.callId,
        teamRef: parent.teamRef,
        labels: childLabels,
      });
      const child = made.session;
      childId = child.id;
      tree.childId = child.id;
      treeRootOf.set(child.id, rootId);
      const inherited = await this.env.uow.sessionProjects.get(this.parentSessionId);
      if (this.binding && inherited?.projectId !== this.binding.projectId) throw new Error("Scoped child project differs from parent");
      if (inherited !== null) {
        await unit.sessionProjects.bind(newSessionProject({ sessionId: child.id, projectId: inherited.projectId, workspace: input.taskFolder ?? this.binding?.workspaceId ?? inherited.workspace }));
      }
      const references = referencePathsOf(parentConfig);
      await unit.sessionSettings.add(
        newSessionSettings({
          sessionId: child.id,
          version: 1,
          config: {
            harness,
            agent: { permissions: aiPermissionSettingsInherited(aiPermissionSettingsInherited(this.permissions, boundary?.permissions), catalogId === null ? input.delegate.agent.settings.permissions : undefined), ...(boundary ? { approvals: { autoApprove: boundary.autoApprove === AiToolAccess.Unknown ? null : boundary.autoApprove ?? null } } : {}), ...(boundary?.tools === undefined ? {} : { tools: { enabled: boundary.tools } }) },
            references: { paths: boundary ? [] : references },
          },
          createdAt: this.env.clock.now(),
          createdBy: caller.id,
        }),
      );
      const started = await this.turns.startTurn(childEnv, {
        caller,
        sessionId: child.id,
        message: prepared?.message ?? input.task,
        settings: AiAgentConfigSchema.parse({
          budget: input.budget,
          ...(generationOverride === undefined ? {} : { generation: generationOverride }),
        }),
        instructions: input.instructions ?? null,
        metadata: {
          delegate: input.delegate.name, [DELEGATED_BY_CALL]: input.callId, origin_session_id: this.parentSessionId,
          ...subAgentRequestMetadata({
            harness,
            ...(input.model === undefined ? {} : { model: input.model }),
            ...(input.reasoning === undefined ? {} : { reasoning: input.reasoning }),
            inheritedModel: input.model === undefined && inherit ? parentModel : null,
            inheritedReasoning: input.reasoning === undefined ? leadReasoning : null,
          }),
        },
      });
      if (prepared !== null) {
        await prepared.onStart({
          unit,
          childSessionId: child.id,
          childTurnId: started.turn.id,
          jobId: this.binding?.jobId ?? null,
          agentRef: catalogId ?? input.delegate.name,
        });
      }
      if (escalating !== null) {
        escalating.bind({ chain: await chainOf(childEnv, child.id), turnId: started.turn.id });
      }
      if (this.binding) await this.binding.beforeExecute({ env: childEnv, child, childTurnId: started.turn.id });
      await unit.commit();
      await this.binding?.afterCommit();
      input.onSession?.(child.id);

      if (this.parentTurnId !== null) emitSubagentStart(childEnv, {
        child,
        childTurnId: started.turn.id,
        parentSessionId: this.parentSessionId,
        parentTurnId: this.parentTurnId,
        parentCallId: input.callId,
        delegate: input.delegate.name,
        task: input.task,
        budget: input.budget,
      });
      const limit = input.delegate.maxRunning;
      if (limit !== undefined) {
        const slots = delegateSlotsOf(this.parentSessionId);
        slot = await slots.acquire(limit, input.signal);
        logDelegateWait({ chat: this.parentSessionId, delegate: input.delegate.name, waitedMs: slot?.waitedMs ?? 0, running: slots.running, waiting: slots.waiting, limit });
      }
      await staggerChildStart();
      const run = this.turns.executeTurn(childEnv, { turnId: started.turn.id, worker: childEnv.worker });
      stop = (): void => {
        void this.cancelChild(childEnv, caller, child, started.turn.id, run.cancel("the lead was stopped"));
      };
      input.signal?.addEventListener("abort", stop, { once: true });
      if (input.signal?.aborted === true) {
        stop();
      }
      const foreground = input.onSession === undefined && this.binding?.jobId == null;
      const emitEnd = (status: AiTurnOutcome) => {
        if (!foreground || status === AiTurnOutcome.Suspended) return;
        emitDelegateDelivery(childEnv, parent, HookEvent.SubagentEnd, {
          agent_name: input.delegate.name,
          child_session_id: child.id,
          job_id: null,
          status,
        });
      };
      ran = true;
      let out: Awaited<typeof run>;
      try {
        out = await run;
      } catch (error) {
        emitEnd(AiTurnOutcome.Failed);
        if (prepared !== null) {
          await prepared.onSettle({ unit, status: AiTurnOutcome.Failed, said: error instanceof Error ? error.message : String(error) });
        }
        throw error;
      }
      if (prepared !== null) {
        await prepared.onSettle({ unit, status: out.response.status, said: aiAgentResponseOutputText(out.response) });
      }
      emitEnd(out.response.status);
      return { response: out.response, childSessionId: child.id };
    } finally {
      prepared?.onRelease?.();
      if (slot !== null) {
        slot.release();
        const slots = delegateSlotsOf(this.parentSessionId);
        logDelegateDone({ chat: this.parentSessionId, delegate: input.delegate.name, running: slots.running, waiting: slots.waiting });
      }
      if (stop !== null) {
        input.signal?.removeEventListener("abort", stop);
      }
      if (escalating !== null) {
        escalating.close();
        if (childId !== null) {
          await this.cancelAsks(childEnv, childId);
        }
      }
      if (own) {
        await (ran ? unit.commit() : unit.rollback()).catch((error: unknown) => {
          console.warn(`the child's unit could not be closed: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
    }
  }

  private async cancelAsks(env: SessionEnv, childSessionId: string): Promise<void> {
    try {
      await cancelApprovalsOf(env, childSessionId);
      await env.uow.commit();
    } catch (error) {
      console.warn(`the pending approvals of ${childSessionId} could not be canceled: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async cancelChild(env: SessionEnv, caller: AiCaller, child: Session, turnId: string, running: boolean): Promise<void> {
    if (!running) {
      return;
    }
    try {
      await requestCancel(env, { caller, sessionId: child.id, turnId, reason: "the lead was stopped", by: "system" });
      await env.uow.commit();
    } catch {
    }
  }
}

export type ListSubAgentSessionsInput = {
  readonly caller: AiCaller;
  readonly sessionId: string;
  readonly turnId?: string | null;
};

export async function listSubAgentSessions(env: SessionEnv, input: ListSubAgentSessionsInput): Promise<readonly Session[]> {
  const parent = await loadSession(env, input.sessionId, input.caller, { action: SessionAction.View });
  if (input.turnId !== undefined && input.turnId !== null) {
    const turn = await env.uow.turns.get(input.turnId);
    if (turn === null || turn.sessionId !== parent.id) {
      throw new SessionNotFound("turn_not_found", `no turn ${input.turnId} in this session`);
    }
  }
  return await env.uow.sessions.childrenOf(parent.id, { parentTurnId: input.turnId ?? null });
}

export type SubAgentSession = Session & {
  readonly execution: SubAgentExecutionDetails;
  readonly turnState: SessionTurnState | null;
  readonly model: string | null;
  readonly turnCount: number;
  readonly totalTokens: number;
  readonly costUsd: string | null;
  readonly startedAt: Date | null;
  readonly endedAt: Date | null;
  readonly childCount: number;
  readonly pendingApprovals: number;
};

export const DELEGATE_TASK_CHARS = 200;

export const DELEGATES_LIMIT = 500;

export async function listSubAgents(env: SessionEnv, input: ListSubAgentSessionsInput): Promise<readonly SubAgentSession[]> {
  return (await withState(env, await listSubAgentSessions(env, input))).map((row) => row.session);
}

export type StatedChild = { readonly session: SubAgentSession; readonly firstTurnId: string | null; readonly lastEventAt: Date | null };

export async function withState(env: SessionEnv, children: readonly Session[]): Promise<readonly StatedChild[]> {
  const ids = children.map((child) => child.id);
  const timelines = [...new Set(children.flatMap((child) => (child.activeTimelineId === null ? [] : [child.activeTimelineId])))];
  const usages = await env.uow.turns.usageOfSessions(ids);
  const onTimeline = await env.uow.turns.onTimelines(timelines);
  const childCounts = await env.uow.sessions.childCounts(ids);
  const pending = await env.uow.approvalAsks.pendingCounts(ids);
  return children.map((child) => {
    const usage = usages.get(child.id) ?? sessionUsage();
    const turns = child.activeTimelineId === null ? [] : (onTimeline.get(child.activeTimelineId) ?? []);
    const latest = turns.length === 0 ? null : turns[turns.length - 1]!;
    return {
      firstTurnId: turns.length === 0 ? null : turns[0]!.id,
      lastEventAt: latest === null ? null : (latest.lastEventAt ?? latest.startedAt),
      session: {
        ...child,
        execution: subAgentExecutionOf(latest, turns[0] ?? null),
        turnState: latest === null ? null : latest.state,
        model: turns.findLast((turn) => turn.model !== null)?.model ?? child.labels.model ?? null,
        turnCount: usage.turns,
        totalTokens: usage.tokens,
        costUsd: usage.turns === 0 || usage.unpricedTurns >= usage.turns ? null : usage.costUsd,
        startedAt: latest === null ? null : latest.startedAt,
        endedAt: latest === null ? null : latest.endedAt,
        childCount: childCounts.get(child.id) ?? 0,
        pendingApprovals: pending.get(child.id) ?? 0,
      },
    };
  });
}

export type DelegateSession = SubAgentSession & {
  readonly task: string;
  readonly parentTitle: string | null;
  readonly agentState: DelegateState;
  readonly agentStateCause: DelegateStateCause | null;
  readonly viewedAt: Date | null;
};

export type ListDelegatesInput = {
  readonly caller: AiCaller;
  readonly sessionId?: string | null;
  readonly projectId?: string | null;
};

export function taskLine(text: string): string {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part.length > 0) ?? "";
  return line.length > DELEGATE_TASK_CHARS ? `${line.slice(0, DELEGATE_TASK_CHARS - 1)}…` : line;
}

export const DELEGATE_DEPTH = 8;

async function descendantsOf(env: SessionEnv, rootId: string): Promise<readonly Session[]> {
  const seen = new Set<string>([rootId]);
  const found: Session[] = [];
  let level: readonly string[] = [rootId];
  for (let depth = 0; depth < DELEGATE_DEPTH && level.length > 0 && found.length < DELEGATES_LIMIT; depth += 1) {
    const next = (await env.uow.sessions.childrenOfMany(level)).filter((child) => !seen.has(child.id));
    next.forEach((child) => seen.add(child.id));
    found.push(...next);
    level = next.map((child) => child.id);
  }
  return found.sort((a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0) || a.id.localeCompare(b.id)).slice(0, DELEGATES_LIMIT);
}

export async function listDelegates(env: SessionEnv, input: ListDelegatesInput): Promise<readonly DelegateSession[]> {
  const bySession = input.sessionId !== undefined && input.sessionId !== null;
  const byProject = input.projectId !== undefined && input.projectId !== null;
  requireInput(bySession !== byProject, "give exactly one of session_id and project_id");
  let children: readonly Session[];
  if (bySession) {
    const parent = await loadSession(env, input.sessionId as string, input.caller, { action: SessionAction.View });
    children = await descendantsOf(env, parent.id);
  } else {
    const visible = env.access.visibility(input.caller);
    if (visibilityNothing(visible)) {
      return [];
    }
    const found = await env.uow.sessions.list({
      visible,
      sessionType: SUBAGENT_SESSION_TYPE,
      projectId: input.projectId as string,
      limit: DELEGATES_LIMIT,
    });
    children = [...found].sort((a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0) || a.id.localeCompare(b.id));
  }
  const stated = await withState(env, children);
  const firstTurns = stated.flatMap((row) => (row.firstTurnId === null ? [] : [row.firstTurnId]));
  const messages = await env.uow.messages.ofTurns(firstTurns);
  const taskOf = new Map<string, string>();
  for (const message of messages) {
    if (!taskOf.has(message.turnId) && message.message.role === AiRole.USER) {
      taskOf.set(message.turnId, taskLine(aiMessageText(message.message)));
    }
  }
  const parents = await env.uow.sessions.byIds([...new Set(children.flatMap((child) => (child.parentSessionId === null ? [] : [child.parentSessionId])))]);
  const titleOf = new Map(parents.map((parent) => [parent.id, parent.title ?? null] as const));
  const viewedOf = new Map<string, Date>();
  for (const tenant of new Set(children.map((child) => child.tenant))) {
    const ofTenant = children.filter((child) => child.tenant === tenant).map((child) => child.id);
    for (const view of await env.uow.sessionViews.ofSessions(tenant, input.caller.id, ofTenant)) {
      viewedOf.set(view.sessionId, view.viewedAt);
    }
  }
  const now = env.clock.now();
  return stated.map(({ session, firstTurnId, lastEventAt }) => {
    const viewedAt = viewedOf.get(session.id) ?? null;
    const { state, cause } = delegateState({
      turnState: session.turnState,
      pendingApprovals: session.pendingApprovals,
      endedAt: session.endedAt,
      viewedAt,
      lastEventAt,
      now,
    });
    return {
      ...session,
      task: firstTurnId === null ? "" : (taskOf.get(firstTurnId) ?? ""),
      parentTitle: session.parentSessionId === null ? null : (titleOf.get(session.parentSessionId) ?? null),
      agentState: state,
      agentStateCause: cause,
      viewedAt,
    };
  });
}
