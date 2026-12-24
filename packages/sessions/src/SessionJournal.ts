
import {
  type IAiPricer,
  type AiAgentEvent,
  AiAgentCommandName,
  AiAgentEventKind,
  HookEvent,
  TurnHooks,
  type HookDispatcher,
  type AiOperationCompletedEvent,
} from "@agent-harness/agent";
import type { AiEventSink } from "@agent-harness/agent/events/Emitter";
import {
  type AiAskAnsweredEvent,
  type AiControlAppliedEvent,
  type AiMessageAppendedEvent,
  type AiModelGeneratedEvent,
  type AiModelRequestedEvent,
} from "@agent-harness/agent/events/Kinds";
import type { AiToolCall } from "@agent-harness/agent/tools/Call";
import { AsyncLock } from "@agent-harness/core/Async";
import { isOperationId, type AiMessage, type AiContextComponent } from "@agent-harness/core";
import type { OperationAttempt, OperationRun } from "@agent-harness/core/operations/Run";
import type { AiUsage } from "@agent-harness/core/generation/index";
import { SessionConflict } from "./Errors";
import { JournalHeartbeat, type HeartbeatHooks, type StartHeartbeatOptions } from "./JournalHeartbeat";
import { type JournalPolicy, newJournalPolicy } from "./JournalPolicy";
import { type ProjectionScope, projectCompaction } from "./JournalProjection";
import { recordOperationRun } from "./OperationRuns";
import { type JournalState, isAbort } from "./JournalState";
import { sessionMessageOf } from "./records/Message";
import { SummaryTrigger } from "./records/Summary";
import { RequestEventKind, SessionRequestState } from "./records/Request";
import type { Session } from "./records/Session";
import { sessionToolCallApply, sessionToolCallOf } from "./records/ToolCall";
import { type SessionTurn, SessionTurnState, type TurnEvent, TurnEventKind } from "./records/Turn";
import type { ISessionUnitOfWork } from "./repositories";
import { type Screen } from "./TurnCause";
import type { TurnSeparator } from "./Separators";
import { startsTurn, writeFirstEdge } from "./TurnEdges";
import { priceUsage, recordUsage } from "./Usage";
import type { OfferingPrices, RecordUsageInput } from "./Usage";

export const STEERS: readonly string[] = [AiAgentCommandName.Inject, AiAgentCommandName.Redirect];

const PULSE_SECONDS = 1.0;

const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

export class SessionJournal implements IAiPricer {
  readonly commit: AiEventSink = async (event: AiAgentEvent): Promise<void> => {
    await this.handle(event);
  };

  private readonly uow: ISessionUnitOfWork;
  private readonly turn: SessionTurn;
  private started: boolean;
  private readonly sessionId: string;
  private readonly requested = new Map<string, { readonly at: Date; readonly composition: readonly AiContextComponent[] | null; readonly prompt: RecordUsageInput["prompt"] }>();
  private readonly turnId: string;
  private readonly state: JournalState;
  private readonly lock = new AsyncLock();
  private readonly beats: JournalHeartbeat;
  private readonly asking = new Set<string>();
  private awaiting = false;
  private readonly scope: ProjectionScope;
  private firstEdge = false;
  private readonly edgesWritten: boolean;
  private readonly embeddingModel: string | null;
  private readonly offering: OfferingPrices | null;
  private readonly tenant: string;
  private readonly hooks: TurnHooks | null;

  constructor(
    uow: ISessionUnitOfWork,
    session: Session,
    turn: SessionTurn,
    policy: JournalPolicy | null = null,
    search: {
      readonly edges?: boolean;
      readonly embeddingModel?: string | null;
      readonly screen?: Screen | null;
      readonly offering?: OfferingPrices | null;
      readonly summaryTrigger?: SummaryTrigger;
      readonly operationRetention?: number;
      readonly hooks?: HookDispatcher | null;
      readonly onSeparator?: ((separator: TurnSeparator) => Promise<void> | void) | null;
    } = {},
  ) {
    this.uow = uow;
    this.turn = turn;
    this.state = { failed: null, hasFailed: false, abandoned: false, lastEventAt: turn.lastEventAt };
    this.started = turn.startedAt !== null;
    this.sessionId = session.id;
    this.tenant = session.tenant;
    this.turnId = turn.id;
    this.hooks = search.hooks == null ? null : new TurnHooks({
      dispatcher: search.hooks,
      context: { sessionId: session.id, tenant: session.tenant, turnId: turn.id },
      now: () => new Date(),
    });
    this.edgesWritten = search.edges === true;
    this.firstEdge = !this.edgesWritten;
    this.embeddingModel = search.embeddingModel ?? null;
    this.offering = search.offering ?? null;
    this.beats = new JournalHeartbeat(uow, this.lock, this.state, turn, session.id);
    this.scope = {
      uow,
      policy: policy ?? newJournalPolicy(),
      sessionId: session.id,
      turnId: turn.id,
      tenant: session.tenant,
      agentRef: session.agentRef,
      sessionType: session.sessionType,
      ownerId: session.ownerId,
      teamRef: session.teamRef,
      embeddingModel: this.embeddingModel,
      screen: search.screen ?? null,
      offering: this.offering,
      summaryTrigger: search.summaryTrigger ?? SummaryTrigger.Tokens,
      operationRetention: search.operationRetention,
      onSeparator: search.onSeparator ?? null,
    };
  }

  async handle(event: AiAgentEvent): Promise<void> {
    await this.lock.run(async () => {
      if (this.state.hasFailed) {
        throw this.state.failed;
      }
      if (this.state.abandoned) {
        throw new SessionConflict("turn_abandoned", "this turn was closed as abandoned while it was running");
      }
      try {
        if (await this.uow.events.applied(this.turnId, event.seq)) {
          await this.uow.commit();
          return;
        }
        await this.apply(event);
        await this.pulse(event.at);
        await this.uow.events.mark(this.turnId, event.seq, event.kind);
        await this.uow.commit();
      } catch (error) {
        if (!isAbort(error)) {
          this.state.failed = error;
          this.state.hasFailed = true;
        }
        await this.uow.rollback();
        throw error;
      }
      if (event.kind === AiAgentEventKind.AskRequested) {
        this.hooks?.emit(HookEvent.SessionQuestion, {
          ask_id: event.ask.id,
          session_type: this.scope.sessionType,
          question_count: event.ask.questions.length,
        }, { at: event.at, seq: event.seq });
      }
      if (event.kind === AiAgentEventKind.ToolApprovalRequested || event.kind === AiAgentEventKind.PermissionRequested) {
        const permission = event.kind === AiAgentEventKind.PermissionRequested;
        this.hooks?.emit(HookEvent.SessionApproval, {
          ask_id: permission ? event.ask.id : event.askId ?? event.call.toolUseId,
          session_type: this.scope.sessionType,
          tool_name: event.call?.name ?? null,
        }, { at: event.at, seq: event.seq });
      }
    });
  }

  private async pulse(at: Date): Promise<void> {
    const last = this.state.lastEventAt;
    if (last === null || (at.getTime() - last.getTime()) / 1000 >= PULSE_SECONDS) {
      this.state.lastEventAt = at;
      this.turn.lastEventAt = at;
      await this.uow.turns.touch(this.turn.id, at);
    }
  }

  startHeartbeat(every: number, now: () => Date, options: StartHeartbeatOptions = {}): void {
    this.beats.start(every, now, options);
  }

  async stopHeartbeat(): Promise<void> {
    await this.beats.stop();
  }

  async heartbeat(at: Date, options: HeartbeatHooks & { readonly write?: boolean; readonly signal?: AbortSignal } = {}): Promise<void> {
    await this.beats.pulse(at, options);
  }

  async cost(address: string, usage: AiUsage, at: Date): Promise<string | null> {
    return await this.lock.run(async () => {
      if (this.state.hasFailed || this.state.abandoned) {
        return null;
      }
      try {
        const offering = this.offering === null ? null : await this.offering(address);
        const cost = priceUsage({ usage, at, offering });
        await this.uow.commit();
        return cost;
      } catch (error) {
        console.warn(`pricing a call of turn ${this.turnId} failed`, error);
        await this.uow.rollback();
        return null;
      }
    });
  }

  async reading<T>(read: (uow: ISessionUnitOfWork) => Promise<T>, signal?: AbortSignal): Promise<T> {
    return await this.lock.run(async () => {
      signal?.throwIfAborted();
      if (this.state.hasFailed) throw this.state.failed;
      if (this.state.abandoned) throw new SessionConflict("turn_abandoned", "this turn was closed as abandoned while it was running");
      try {
        const result = await read(this.uow);
        signal?.throwIfAborted();
        await this.uow.commit();
        return result;
      } catch (error) {
        await this.uow.rollback();
        throw error;
      }
    });
  }

  private async apply(event: AiAgentEvent): Promise<void> {
    switch (event.kind) {
      case AiAgentEventKind.MessageAppended:
        await this.message(event as AiMessageAppendedEvent);
        return;
      case AiAgentEventKind.ToolCallsRequested:
        for (const call of event.calls) {
          await this.call(call);
        }
        return;
      case AiAgentEventKind.ToolRepaired:
        await this.call(event.call, event.repaired[0] ?? null);
        return;
      case AiAgentEventKind.ControlApplied:
        if (STEERS.includes((event as AiControlAppliedEvent).command) && event.ref !== null) {
          await this.steerApplied(event as AiControlAppliedEvent);
        }
        return;
      case AiAgentEventKind.ToolApprovalRequested:
        await this.call(event.call);
        await this.asked(event.call.toolUseId);
        await this.uow.turns.personAsked(this.turn, "approval", event.askId ?? event.call.toolUseId);
        return;
      case AiAgentEventKind.PermissionRequested:
        if (event.call !== null) await this.call(event.call);
        await this.asked(event.ask.id);
        await this.uow.turns.personAsked(this.turn, "approval", event.ask.id);
        return;
      case AiAgentEventKind.PermissionApproved:
      case AiAgentEventKind.PermissionDenied:
        if (event.call !== null) await this.call(event.call);
        await this.decided(event.ask.id);
        return;
      case AiAgentEventKind.ToolApprovalAccepted:
      case AiAgentEventKind.ToolApprovalDenied:
        await this.call(event.call);
        await this.decided(event.call.toolUseId);
        return;
      case AiAgentEventKind.AskRequested:
        if (event.call !== null && event.call !== undefined) {
          await this.call(event.call);
        }
        await this.asked(event.ask.id);
        await this.uow.turns.personAsked(this.turn, "question", event.ask.id);
        return;
      case AiAgentEventKind.AskAnswered:
      case AiAgentEventKind.AskDeclined:
      case AiAgentEventKind.AskExpired:
        if (event.call !== null && event.call !== undefined) {
          await this.call(event.call);
        }
        await this.decided((event as AiAskAnsweredEvent).ask.id);
        return;
      case AiAgentEventKind.ModelRequested:
        this.requested.set(requestKey(event.step, String(event.purpose), event.node), { at: event.at, composition: (event.composition as readonly AiContextComponent[] | null | undefined) ?? null, prompt: promptOf(event) });
        return;
      case AiAgentEventKind.ModelGenerated:
        await this.generated(event as AiModelGeneratedEvent);
        return;
      case AiAgentEventKind.OperationCompleted:
      case AiAgentEventKind.OperationFailed:
      case AiAgentEventKind.OperationSkipped:
        await this.operationRun(event as AiOperationCompletedEvent);
        return;
      case AiAgentEventKind.TurnStarted:
        if (!this.started) {
          this.started = true;
          this.turn.startedAt = event.at;
          await this.uow.turns.save(this.turn);
        }
        return;
      default: {
        const call = (event as { call?: unknown }).call;
        if (typeof call === "object" && call !== null && "callId" in call) {
          await this.call(call as AiToolCall);
        }
      }
    }
  }


  private async asked(toolUseId: string): Promise<void> {
    this.asking.add(toolUseId);
    if (!this.awaiting) {
      this.awaiting = true;
      await this.moved({ kind: TurnEventKind.HoldApproval, askAnnouncedSeparately: true });
    }
  }

  private async moved(event: TurnEvent): Promise<void> {
    if (!(await this.uow.turns.move(this.turn, event))) {
      await this.uow.turns.reload(this.turn);
    }
  }

  private async decided(toolUseId: string): Promise<void> {
    this.asking.delete(toolUseId);
    if (this.asking.size === 0 && this.awaiting) {
      this.awaiting = false;
      await this.moved({ kind: TurnEventKind.ReleaseApproval });
    }
  }

  private async generated(event: AiModelGeneratedEvent): Promise<void> {
    if (isOperationId(String(event.purpose))) {
      this.requested.delete(requestKey(event.step, String(event.purpose), event.node));
      return;
    }
    const generation = event.generation;
    const key = requestKey(event.step, String(event.purpose), event.node);
    const asked = this.requested.get(key);
    this.requested.delete(key);
    await recordUsage(this.uow, {
      tenant: this.tenant,
      sessionId: this.sessionId,
      turnId: this.turnId,
      messageId: generation.message.id ?? `generated-${event.seq}`,
      purpose: String(event.purpose),
      step: event.step,
      node: event.node,
      address: event.address,
      offering: this.offering === null || event.address === null ? null : await this.offering(event.address),
      stopReason: String(generation.stopReason),
      usage: generation.usage,
      at: event.at,
      latencyMs: asked !== undefined ? Math.trunc(event.at.getTime() - asked.at.getTime()) : null,
      components: asked?.composition ?? null,
      prompt: asked?.prompt ?? null,
    });
  }

  private async steerApplied(event: AiControlAppliedEvent): Promise<void> {
    const ref = String(event.ref);
    if (!UUID.test(ref)) {
      return;
    }
    const request = await this.uow.requests.get(ref);
    if (request !== null && request.state === SessionRequestState.Queued) {
      request.appliedToTurnId = this.turnId;
      request.appliedAt = event.at;
      await this.uow.requests.move(request, RequestEventKind.Apply);
    }
  }

  async record(message: AiMessage): Promise<void> {
    await this.lock.run(async () => {
      if (this.state.hasFailed) {
        throw this.state.failed;
      }
      try {
        await this.store(message);
        await this.uow.commit();
      } catch (error) {
        if (!isAbort(error)) {
          this.state.failed = error;
          this.state.hasFailed = true;
        }
        await this.uow.rollback();
        throw error;
      }
    });
  }

  private async operationRun(event: AiOperationCompletedEvent): Promise<void> {
    const run: OperationRun = {
      ...event.run,
      tenant: this.tenant,
      sessionId: this.sessionId,
      timelineId: this.scope.policy.timelineId ?? event.run.timelineId,
      turnId: this.turnId,
    };
    await recordOperationRun(this.scope, run, event.attempts, event.at);
  }

  async recordRun(run: OperationRun, attempts: readonly OperationAttempt[], at: Date): Promise<void> {
    await this.recordRuns([{ run, attempts }], at);
  }

  /** Records every run, then commits once: one write unit, one commit, however many runs. */
  async recordRuns(runs: readonly { readonly run: OperationRun; readonly attempts: readonly OperationAttempt[] }[], at: Date): Promise<void> {
    await this.lock.run(async () => {
      if (this.state.hasFailed) {
        throw this.state.failed;
      }
      try {
        for (const { run, attempts } of runs) {
          await recordOperationRun(this.scope, run, attempts, at);
        }
        await this.uow.commit();
      } catch (error) {
        if (!isAbort(error)) {
          this.state.failed = error;
          this.state.hasFailed = true;
        }
        await this.uow.rollback();
        throw error;
      }
    });
  }

  private async message(event: AiMessageAppendedEvent): Promise<void> {
    await this.store(event.message);
    await projectCompaction(this.scope, event.message);
  }

  private async store(message: AiMessage): Promise<void> {
    const sequence = await this.uow.messages.count(this.turnId);
    await this.uow.messages.append(sessionMessageOf(this.turnId, sequence, message));
    await this.begin(message);
  }

  private async begin(message: AiMessage): Promise<void> {
    if (this.firstEdge || !startsTurn(message) || message.id === null || message.id === undefined) {
      return;
    }
    this.firstEdge = true;
    if ((await this.uow.edges.ofTurn(this.turnId)).length === 0) {
      await writeFirstEdge(
        this.uow,
        { turnId: this.turnId, sessionId: this.sessionId, tenant: this.tenant },
        { role: message.role.value, messageId: message.id },
        this.embeddingModel,
      );
    }
  }

  private async call(call: AiToolCall, repairOf: string | null = null): Promise<void> {
    const row = await this.uow.toolCalls.get(this.turnId, call.callId);
    if (row === null) {
      await this.uow.toolCalls.add(sessionToolCallOf(this.turnId, call, repairOf));
      return;
    }
    sessionToolCallApply(row, call);
    if (repairOf !== null) {
      row.repairOf = repairOf;
    }
    await this.uow.toolCalls.save(row);
  }
}

/** What the call sent: the system parts (when the emitter had them) and the tool definitions. Null when neither is known. */
function promptOf(event: AiModelRequestedEvent): RecordUsageInput["prompt"] {
  const systemParts = event.systemParts ?? null;
  if (systemParts === null) {
    return null;
  }
  const tools = (event.context?.tools ?? []).map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.inputSchema }));
  return { systemParts: systemParts.map((part) => ({ kind: part.kind, name: part.name, text: part.text })), tools };
}

function requestKey(step: number, purpose: string, node: string | null): string {
  return JSON.stringify([step, purpose, node]);
}
