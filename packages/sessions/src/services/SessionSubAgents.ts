/**
 * Sub-agents with sessions (docs/JOBS_AND_SUBAGENT_SESSIONS.md, section 2).
 *
 * A delegate run through a session host is a **child session**: a real session (`sessionType: "subagent"`, owned by the lead's
 * caller) with its own timeline, one turn, messages, calls, events, usage and trace, linked to the lead's turn and call by
 * `parentSessionId`, `parentTurnId` and `parentCallId`. `SessionDelegateRunner` makes and runs it; the turn runner hands one
 * to every agent request (`delegateRunner`), so a delegate's call reaches it through `AiToolInvocation.delegates`.
 *
 * - The child's turn is an ordinary turn, started and executed with the session services, so it is journaled as any is.
 * - Approvals move up the chain of parent sessions. An approver the host gave a run (an explicit one) is lent down to its
 *   delegates, and on to theirs, so an ask goes to the nearest ancestor that has one. When no run up the chain has one, the
 *   child's asks are raised at the origin session as stored asks (`EscalatingApprover`, SessionApprovals.ts), answerable there
 *   and from every session on the way.
 * - The child's budget is the delegate's own. Stopping the lead (`input.signal`) cancels the child's turn.
 * - A child with delegates of its own makes grandchild sessions, linked to the child: its turn is given a runner as well.
 * - Reading a child needs the right to view its parent (`loadSession`).
 */

import type { AiAgent } from "@agent-harness/agent/Agent";
import type { AiDelegate, AiDelegateRun, IAiDelegateRunner } from "@agent-harness/agent/Delegates";
import { type AiSlot, delegateSlotsOf, logDelegateDone, logDelegateWait } from "@agent-harness/agent";
import { aiAgentResponseOutputText, type IAiToolRuntime, AiToolAccess } from "@agent-harness/agent";
import { AiAgentConfigSchema, resolveApprovalSettings } from "@agent-harness/agent/records/AgentConfig";
import type { AiApprover } from "@agent-harness/agent/tools/Approval";
import { aiPermissionSettingsInherited, type AiPermissionSettings } from "@agent-harness/agent";
import { type AiCaller, AiCallerSchema } from "@agent-harness/core/Caller";
import { SessionAction, visibilityNothing } from "../Access";
import { AgentRole, AiRole, HARNESS_NAME, aiMessageText, delegateState } from "@agent-harness/core";
import type { DelegateState, DelegateStateCause } from "@agent-harness/core";
import { type AgentForOptions, type BuiltAgent, type IAgentSource, StaticAgentSource, isBuiltAgent } from "../Agents";
import { SessionNotFound } from "../Errors";
import { emitDelegateDelivery, emitSubagentStart } from "../Hooks";
import { reasoningOf } from "../Separators";
import { AiTurnOutcome, HookEvent } from "@agent-harness/agent";
import { type Session, type SessionConfig, type SessionTurnState, newSessionProject, newSessionSettings, newSessionType, referencePathsOf } from "../records";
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

/** The session type of a sub-agent's session. */
export const SUBAGENT_SESSION_TYPE = "subagent";

/** How much of the task a child's title keeps. */
const TITLE_TASK_CHARS = 60;

/**
 * Make sure the `subagent` session type exists (a deployment that seeds its types may seed it too). Does not commit. An upsert
 * that keeps what is there, not a check and an insert: parallel delegates of one lead all ensure it at once, and none may fail.
 */
export async function ensureSubAgentSessionType(uow: ISessionUnitOfWork): Promise<void> {
  await uow.sessionTypes.ensure(
    newSessionType({
      code: SUBAGENT_SESSION_TYPE,
      name: "Sub-agent",
      description: "The session a delegate of another agent runs in: linked to the lead's turn and call.",
    }),
  );
}

/**
 * An agent source for a child's turn: the delegate's agent, committing through the child's journal. `approver` is who it asks:
 * an explicit one lent from up the chain, else the escalating one; an agent that has an approver of its own and is lent none
 * keeps it (`null` here).
 */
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

/**
 * The agent source of a catalog delegate's child: the host's own (`env.agents`, which lays the child's `delegate` binding over its
 * agent), asked as a delegate is, with the approver lent down the chain.
 */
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

/**
 * What a child's turn is started and executed with (`SessionTurns.ts`). Handed in, so this file does not import the module
 * whose turns it runs: that would close an import cycle with the turn runner.
 */
export type SubAgentTurns = { readonly startTurn: typeof startTurn; readonly executeTurn: typeof executeTurn };

/** Trusted tool boundary, installed after catalog construction and before the child's internal loop runs. */
export interface TrustedDelegateToolBoundary {
  readonly runtime: IAiToolRuntime;
  readonly permissions: AiPermissionSettings;
  readonly autoApprove?: AiToolAccess | null;
  readonly tools?: readonly string[];
  validate(): Promise<void>;
  /** Source construction owns the turn unit; do not open a competing reader there. */
  validateInUnit?(env: SessionEnv): Promise<void>;
}

/** Trusted-only binding; never accepted from a model tool input. Durable fact is committed before executeTurn. */
export interface TrustedDelegateBinding extends TrustedDelegateToolBoundary {
  readonly projectId: string;
  readonly workspaceId: string;
  readonly issueId: string;
  /** The job this child runs for: the `worker` link of its issue names it. */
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
    const agent = original.withToolRuntime(this.scope.runtime);
    return isBuiltAgent(built) ? { ...built, agent } : agent;
  }
}

/** Runs a delegate as a child session of one turn of the lead's session. */
export class SessionDelegateRunner implements IAiDelegateRunner {
  constructor(
    private readonly env: SessionEnv,
    private readonly turns: SubAgentTurns,
    private readonly parentSessionId: string,
    private readonly parentTurnId: string | null,
    /** The lead turn's explicit approver: the one the host gave the run, not the session approver the turn runner installs. */
    private readonly explicit: AiApprover | null = null,
    private readonly permissions: AiPermissionSettings = {},
    private readonly binding?: TrustedDelegateBinding,
    private readonly toolBoundary?: TrustedDelegateToolBoundary,
  ) {}

  async run(input: Parameters<IAiDelegateRunner["run"]>[0]): Promise<AiDelegateRun> {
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
    // a task folder the lead asked for is made first: when it cannot be, nothing of the child exists
    if (input.taskFolder !== undefined) {
      const bound = await this.env.uow.sessionProjects.get(this.parentSessionId);
      // Release the lead turn's read lease before the host makes the task folder (its own unit + git worktree I/O).
      await this.env.uow.commit();
      await makeDelegateTaskFolder(this.env.taskFolders, caller, bound, input.taskFolder, this.parentSessionId);
    }
    // the nearest explicit approver wins: the lead's is lent (the escalating one a lead's own run was given is not explicit)
    const lent = isEscalating(this.explicit) ? null : this.explicit;
    const escalating =
      lent === null && input.delegate.agent.approver === null
        ? new EscalatingApprover(this.env, {
            callerId: caller.id,
            timeoutSeconds: resolveApprovalSettings(input.delegate.agent.settings.approvals).approvalTimeout,
          })
        : null;
    const approver = lent ?? (escalating !== null ? escalating.approver : null);
    // a child with a unit of its own where there is one (another connection), else the lead's
    const unit = this.env.openUnit !== null ? this.env.openUnit() : this.env.uow;
    const own = unit !== this.env.uow;
    // a delegate that names a catalog agent runs as it: refused here (a tool error the lead's model reads) before any session is made
    const catalogId = input.delegate.agentId ?? null;
    if (catalogId !== null) {
      await catalogEntryOf(this.env, catalogId);
    }
    let childEnv: SessionEnv = {
      ...this.env,
      uow: unit,
      agents: catalogId === null || this.env.agents === null ? new DelegateAgentSource(input.delegate.agent, approver) : new CatalogDelegateSource(this.env.agents, approver),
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
      const parentTurn = this.parentTurnId === null ? null : await unit.turns.get(this.parentTurnId);
      const parentModel =
        (typeof parent.labels.model === "string" && parent.labels.model.trim() !== "" ? parent.labels.model.trim() : null) ??
        parentTurn?.model ??
        null;
      const parentReasoning =
        (typeof parent.labels.reasoning === "string" && parent.labels.reasoning.trim() !== "" ? parent.labels.reasoning.trim() : null) ??
        (parentTurn !== null ? reasoningOf(parentTurn.snapshot["settings"]) : null);
      const leadModel = input.model ?? parentModel;
      const switchingModel = input.model !== undefined && input.model !== parentModel;
      const leadReasoning = switchingModel ? null : parentReasoning;
      const baseLabels = prepared?.labels ?? parent.labels;
      const childLabels: Record<string, string> = { ...baseLabels };
      if (leadModel !== null) {
        childLabels.model = leadModel;
      }
      if (leadReasoning !== null) {
        childLabels.reasoning = leadReasoning;
      } else if (switchingModel) {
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
        // the lead's labels too (a team label, a cost centre): a policy that shows a team its sessions by label, and a search
        // that applies it in the SQL, then shows the team the sub-agents' sessions as `mayView` already lets it read them
        labels: childLabels,
      });
      const child = made.session;
      childId = child.id;
      // a delegate of a project chat works in the same project and task folder: the host serves folders by the child's own row
      const inherited = await this.env.uow.sessionProjects.get(this.parentSessionId);
      if (this.binding && inherited?.projectId !== this.binding.projectId) throw new Error("Scoped child project differs from parent");
      if (inherited !== null) {
        await unit.sessionProjects.bind(newSessionProject({ sessionId: child.id, projectId: inherited.projectId, workspace: input.taskFolder ?? this.binding?.workspaceId ?? inherited.workspace }));
      }
      // The child's layer carries the effective parent grant, reference paths, and harness (unless scoped to the internal boundary).
      const parentConfig = await sessionConfigOf(this.env, parent);
      const references = referencePathsOf(parentConfig);
      const inheritedHarness = boundary
        ? undefined
        : parentConfig.harness ?? (parentTurn?.harness && parentTurn.harness !== HARNESS_NAME ? parentTurn.harness : undefined);
      await unit.sessionSettings.add(
        newSessionSettings({
          sessionId: child.id,
          version: 1,
          // A catalog delegate's agent is only a fallback placeholder; its real definition is bound by CatalogDelegateSource.
          config: {
            ...(boundary ? { harness: HARNESS_NAME } : inheritedHarness === undefined ? {} : { harness: inheritedHarness }),
            agent: { permissions: aiPermissionSettingsInherited(aiPermissionSettingsInherited(this.permissions, boundary?.permissions), catalogId === null ? input.delegate.agent.settings.permissions : undefined), ...(boundary ? { approvals: { autoApprove: boundary.autoApprove === AiToolAccess.Unknown ? null : boundary.autoApprove ?? null } } : {}), ...(boundary?.tools === undefined ? {} : { tools: { enabled: boundary.tools } }) },
            references: { paths: boundary ? [] : references },
          },
          createdAt: this.env.clock.now(),
          createdBy: caller.id,
        }),
      );
      const leadText = {
        ...(leadModel === null ? {} : { model: leadModel }),
        ...(leadReasoning === null ? {} : { reasoning: leadReasoning }),
      };
      const generationOverride =
        Object.keys(leadText).length === 0
          ? undefined
          : (() => {
              const full = AiAgentConfigSchema.safeParse({ generation: { text: leadText } });
              if (full.success) return full.data.generation;
              return leadModel === null ? undefined : AiAgentConfigSchema.parse({ generation: { text: { model: leadModel } } }).generation;
            })();
      const started = await this.turns.startTurn(childEnv, {
        caller,
        sessionId: child.id,
        message: prepared?.message ?? input.task,
        settings: AiAgentConfigSchema.parse({
          // the limits the delegate names; the child's own type and agent settings say the rest, and none is a limit
          budget: input.budget,
          // a delegate runs on the model and reasoning its lead's turn ran on (or the lead's explicit override)
          ...(generationOverride === undefined ? {} : { generation: generationOverride }),
        }),
        instructions: input.instructions ?? null,
        metadata: { delegate: input.delegate.name, delegated_by_call: input.callId, origin_session_id: this.parentSessionId },
      });
      // delegation lifecycle start runs after `startTurn` (needs childTurnId), still inside `unit` before `unit.commit()`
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
        // its asks are raised at the origin of the chain this child hangs from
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
      // the child's turn is `pending` until the chat has a free place (`limits.maxRunningDelegates`); a stop while it waits ends the wait, and the turn is then stopped below as at any other time
      const limit = input.delegate.maxRunning;
      if (limit !== undefined) {
        const slots = delegateSlotsOf(this.parentSessionId);
        slot = await slots.acquire(limit, input.signal);
        logDelegateWait({ chat: this.parentSessionId, delegate: input.delegate.name, waitedMs: slot?.waitedMs ?? 0, running: slots.running, waiting: slots.waiting, limit });
      }
      const run = this.turns.executeTurn(childEnv, { turnId: started.turn.id, worker: childEnv.worker });
      stop = (): void => {
        void this.cancelChild(childEnv, caller, child, started.turn.id, run.cancel("the lead was stopped"));
      };
      input.signal?.addEventListener("abort", stop, { once: true });
      if (input.signal?.aborted === true) {
        stop();
      }
      // Background delegates report through SessionJobs after delivery to the parent.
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
      // whatever happened, from the first statement on: the listener, the asks, and the child's unit (a connection) are let go
      if (stop !== null) {
        input.signal?.removeEventListener("abort", stop);
      }
      if (escalating !== null) {
        // the turn is over: what it still asked of the origin session is no longer asked
        escalating.close();
        if (childId !== null) {
          await this.cancelAsks(childEnv, childId);
        }
      }
      if (own) {
        // a unit whose turn never ran has nothing to keep
        await (ran ? unit.commit() : unit.rollback()).catch((error: unknown) => {
          console.warn(`the child's unit could not be closed: ${error instanceof Error ? error.message : String(error)}`);
        });
      }
    }
  }

  /** The child's pending asks become canceled, in the unit that ran it. */
  private async cancelAsks(env: SessionEnv, childSessionId: string): Promise<void> {
    try {
      await cancelApprovalsOf(env, childSessionId);
      await env.uow.commit();
    } catch (error) {
      console.warn(`the pending approvals of ${childSessionId} could not be canceled: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  /** Record the cancel on the child's turn, for a reader in another process; the running loop is already told. */
  private async cancelChild(env: SessionEnv, caller: AiCaller, child: Session, turnId: string, running: boolean): Promise<void> {
    if (!running) {
      return;
    }
    try {
      await requestCancel(env, { caller, sessionId: child.id, turnId, reason: "the lead was stopped", by: "system" });
      await env.uow.commit();
    } catch {
      // the loop was stopped in this process: a cancel that cannot be recorded changes nothing it does
    }
  }
}

export type ListSubAgentSessionsInput = {
  readonly caller: AiCaller;
  /** The lead's session. */
  readonly sessionId: string;
  /** Only the sub-agents of this turn of it. */
  readonly turnId?: string | null;
};

/**
 * The sessions the lead's session (or one of its turns) started, oldest first. Whoever may view the lead's session may read
 * them; a turn that is not the session's is not found.
 */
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

/**
 * A sub-agent's session with how its work stands: what a graph of sub-agents shows without a call per child. `turnState` is the
 * state of its latest turn on its active timeline (null before it has one); `startedAt` and `endedAt` are that turn's; `turnCount`,
 * `totalTokens` and `costUsd` are the whole session's (`costUsd` is null when no turn of it was priced); `childCount` is how many
 * sessions it started itself; `pendingApprovals` is how many asks it holds that wait for a person.
 */
export type SubAgentSession = Session & {
  readonly turnState: SessionTurnState | null;
  readonly turnCount: number;
  readonly totalTokens: number;
  readonly costUsd: string | null;
  readonly startedAt: Date | null;
  readonly endedAt: Date | null;
  readonly childCount: number;
  readonly pendingApprovals: number;
};

/** The most characters of a delegated task a `DelegateSession` keeps. */
export const DELEGATE_TASK_CHARS = 200;

/** The most delegates one `listDelegates` call reads (a whole project's). */
export const DELEGATES_LIMIT = 500;

/** `listSubAgentSessions`, each child with its state (`SubAgentSession`). Same access rules and order. */
export async function listSubAgents(env: SessionEnv, input: ListSubAgentSessionsInput): Promise<readonly SubAgentSession[]> {
  return (await withState(env, await listSubAgentSessions(env, input))).map((row) => row.session);
}

export type StatedChild = { readonly session: SubAgentSession; readonly firstTurnId: string | null; readonly lastEventAt: Date | null };

/** The state of each child (`SubAgentSession`), read in a fixed number of queries whatever their count. */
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
        turnState: latest === null ? null : latest.state,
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

/**
 * A delegate's session as a chat's pane shows it: its state (`SubAgentSession`), `task` (the first line of what it was asked,
 * cut to `DELEGATE_TASK_CHARS`; empty when unknown) and `parentTitle` (the title of the session that started it; null when
 * that has none).
 */
export type DelegateSession = SubAgentSession & {
  readonly task: string;
  readonly parentTitle: string | null;
  /** `delegateState` of the newest turn, as seen by the caller (docs/AGENT_SESSIONS.md, "Agent states"). */
  readonly agentState: DelegateState;
  /** Why `agentState` is `unknown`; null for every other state. */
  readonly agentStateCause: DelegateStateCause | null;
  /** When the caller last opened the session (`sessions.mark_seen`); null when never. */
  readonly viewedAt: Date | null;
};

export type ListDelegatesInput = {
  readonly caller: AiCaller;
  /** The delegates of this chat. */
  readonly sessionId?: string | null;
  /** The delegates of every chat of this project the caller may view. */
  readonly projectId?: string | null;
};

/** The first non-empty line of a task, cut to `DELEGATE_TASK_CHARS` with an ellipsis. */
export function taskLine(text: string): string {
  const line = text.split(/\r?\n/).map((part) => part.trim()).find((part) => part.length > 0) ?? "";
  return line.length > DELEGATE_TASK_CHARS ? `${line.slice(0, DELEGATE_TASK_CHARS - 1)}…` : line;
}

/** How many generations of delegates under a chat a listing follows (a delegate of a delegate is one more). */
export const DELEGATE_DEPTH = 8;

/**
 * Every session under `rootId` (its delegates, theirs, and so on), oldest first: one query per generation, not per child.
 * A chat's delegates listing shows the whole tree, so a nested delegate is listed like a direct one.
 */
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

/**
 * The delegates of one chat (`sessionId`, with theirs under them) or of a whole project (`projectId`), oldest first, each with its state, its task and
 * its parent's title: exactly one of the two is given. A fixed number of queries whatever the count (no call per child).
 * A chat's needs the right to view it; a project's are the sub-agent sessions bound to it that the caller may view.
 */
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
  // the caller's views of every listed session: one query per tenant (a listing is of one tenant in practice)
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
