
import {
  type IAiPricer,
  type AiAgentEvent,
  AiAgentCommandName,
  AiAgentEventKind,
  AiModelPurpose,
  HookEvent,
  TurnHooks,
  type HookDispatcher,
  type AiOperationCompletedEvent,
  type IAiSteerDelivery,
} from "@agent-harness/agent";
import type { AiEventSink } from "@agent-harness/agent/Authoring";
import {
  type AiAskAnsweredEvent,
  type AiControlAppliedEvent,
  type AiMessageAppendedEvent,
  type AiModelGeneratedEvent,
  type AiModelRequestedEvent,
} from "@agent-harness/agent/Authoring";
import type { AiToolCall } from "@agent-harness/agent/Authoring";
import { isFinishingNode, SessionActivity } from "@agent-harness/protocol";
import { AsyncLock } from "@agent-harness/core/Async";
import { HostLogKind, HostLogLevel, hostLog } from "@agent-harness/core/HostLog";
import { AiRole, assertNever, isOperationId, type AiMessage, type AiContextComponent } from "@agent-harness/core";
import { aiMessageExtensions } from "@agent-harness/core/Authoring";
import { AiHarnessRunExtension } from "@agent-harness/agent/Authoring";
import type { OperationAttempt, OperationRun } from "@agent-harness/core/Authoring";
import type { AiUsage } from "@agent-harness/core/Authoring";
import { SessionConflict } from "./Errors";
import { BATCH_FLUSH_MS, BATCH_MAX_EVENTS, BatchActionKind, type BatchAction, type BatchEvent, BatchEventKind, type BatchState, batchIdle, batchStep } from "./JournalBatch";
import { type JournalRetryPolicy, journalRetryPolicy, nextBusyDelay } from "./JournalRetry";
import { JournalHeartbeat, type HeartbeatHooks, type StartHeartbeatOptions } from "./JournalHeartbeat";
import { type JournalPolicy, newJournalPolicy } from "./JournalPolicy";
import { type ProjectionScope, memoriesOfTurns, projectCompaction, recordCompactBlock, recordTurnSummary } from "./JournalProjection";
import type { CompactBlockToSave } from "@agent-harness/agent";
import type { TurnSummaryRecord, TurnSummaryRecorded } from "./JournalProjection";
import { recordOperationRun } from "./OperationRuns";
import { type JournalState, isAbort } from "./JournalState";
import { sessionMessageOf } from "./records/Message";
import { SummaryTrigger } from "./records/Summary";
import {
  RequestAttemptEventKind,
  RequestAttemptState,
  RequestEventKind,
  SessionRequestState,
  requestAttempt,
  requestAttemptStep,
  withRequestAttempt,
} from "./records/Request";
import { INLINE } from "./services/TurnTypes";
import { JournalSteerDelivery } from "./SteerDelivery";
import type { Session } from "./records/Session";
import { sessionToolCallApply, sessionToolCallOf } from "./records/ToolCall";
import { type SessionTurn, SessionTurnState, type TurnEvent, TurnEventKind } from "./records/Turn";
import type { ISessionUnitOfWork } from "./repositories";
import { type Screen } from "./TurnCause";
import { appendTurnSeparator, type TurnSeparator } from "./Separators";
import { runtimeTransition } from "./RuntimeContext";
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
  private readonly owner: string;
  readonly steerDelivery: IAiSteerDelivery;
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
  private batch: BatchState = batchIdle;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly flushMs: number;
  private readonly maxEvents: number;
  private readonly retry: JournalRetryPolicy;
  private readonly signal: AbortSignal | null;
  private readonly now: () => Date;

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
      readonly flushMs?: number;
      readonly maxBatchEvents?: number;
      /** Total wait for a busy database per batch; default JOURNAL_BUSY_WAIT_MS. */
      readonly busyWaitMs?: number;
      /** First wait after a lease timeout (doubles up to the cap); default JOURNAL_BUSY_BACKOFF_MS. */
      readonly busyBackoffMs?: number;
      /** The turn's cancellation: a wait for a busy database ends at once when it aborts. */
      readonly signal?: AbortSignal | null;
      /** The time of what `recordTurnSummary` writes. */
      readonly now?: () => Date;
    } = {},
  ) {
    this.uow = uow;
    this.flushMs = search.flushMs ?? BATCH_FLUSH_MS;
    this.maxEvents = search.maxBatchEvents ?? BATCH_MAX_EVENTS;
    this.retry = {
      busyWaitMs: search.busyWaitMs ?? journalRetryPolicy.busyWaitMs,
      backoffMs: search.busyBackoffMs ?? journalRetryPolicy.backoffMs,
      capMs: journalRetryPolicy.capMs,
    };
    this.signal = search.signal ?? null;
    this.now = search.now ?? (() => new Date());
    this.turn = turn;
    this.state = { failed: null, hasFailed: false, abandoned: false, lastEventAt: turn.lastEventAt };
    this.started = turn.startedAt !== null;
    this.sessionId = session.id;
    this.tenant = session.tenant;
    this.turnId = turn.id;
    this.owner = turn.claimedBy ?? INLINE;
    this.hooks = search.hooks == null ? null : new TurnHooks({
      dispatcher: search.hooks,
      context: { sessionId: session.id, tenant: session.tenant, turnId: turn.id },
      now: () => new Date(),
    });
    this.edgesWritten = search.edges === true;
    this.firstEdge = !this.edgesWritten;
    this.embeddingModel = search.embeddingModel ?? null;
    this.offering = search.offering ?? null;
    this.beats = new JournalHeartbeat(uow, this.lock, this.state, turn, session.id, async () => await this.drain());
    this.steerDelivery = new JournalSteerDelivery({
      sessionId: session.id,
      turnId: turn.id,
      owner: this.owner,
      run: async (work) => await this.reading(work),
    });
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

  /**
   * Buffers the event. The batch is written in one unit at a flush point: 200 ms after the first buffered event,
   * the 256th buffered event, an event that asks a person (or records the answer) or suspends the turn,
   * or an explicit flush(). The promise of a risky event resolves after its batch is committed.
   */
  async handle(event: AiAgentEvent): Promise<void> {
    await this.lock.run(async () => {
      this.refuse();
      await this.step({ kind: BatchEventKind.Enqueue, event });
    });
  }

  /** Writes every buffered event now. Call it before a turn is closed, stopped or abandoned. A failed journal rethrows its error. */
  async flush(): Promise<void> {
    await this.lock.run(async () => {
      this.refuse();
      await this.step({ kind: BatchEventKind.Flush });
    });
  }

  private refuse(): void {
    if (this.state.hasFailed) {
      throw this.state.failed;
    }
    if (this.state.abandoned) {
      this.batch = batchStep(this.batch, { kind: BatchEventKind.Discard }).state;
      this.disarm();
      throw new SessionConflict("turn_abandoned", "this turn was closed as abandoned while it was running");
    }
  }

  /** Runs one transition of the batch machine and performs its action. Call it under the lock. */
  private async step(input: BatchEvent): Promise<void> {
    const { state, action } = batchStep(this.batch, input, this.maxEvents);
    this.batch = state;
    await this.perform(action);
  }

  private async perform(action: BatchAction): Promise<void> {
    switch (action.kind) {
      case BatchActionKind.None:
        return;
      case BatchActionKind.ArmTimer:
        this.arm();
        return;
      case BatchActionKind.Throw:
        throw action.error;
      case BatchActionKind.Write:
        this.disarm();
        await this.write(action.events);
        return;
      default:
        return assertNever(action, "batch action");
    }
  }

  /**
   * Writes the batch, in seq order, in one unit: applied check, apply, pulse, mark for each event, then one commit.
   * A lease timeout (the database is busy) rolls the unit back and tries the same events again after a backoff
   * (the applied check makes a try idempotent) until `busyWaitMs` is spent or the turn is cancelled or abandoned.
   * Any other error, or a spent bound, fails the journal: the error is stored and rethrown.
   */
  private async write(events: readonly AiAgentEvent[]): Promise<void> {
    let written: AiAgentEvent[] = [];
    const first = performance.now();
    let attempt = 0;
    for (;;) {
      written = [];
      const separators: TurnSeparator[] = [];
      let snapshot: SessionTurn["snapshot"] | undefined;
      try {
        const seen = new Set<number>();
        for (const event of events) {
          if (seen.has(event.seq) || (await this.uow.events.applied(this.turnId, event.seq))) {
            continue;
          }
          seen.add(event.seq);
          if (event.kind === AiAgentEventKind.RuntimeUpdated) {
            const target = await this.uow.turns.get(this.turnId);
            if (target) {
              const next = runtimeTransition(target, event.update, event.harnessSessionId, event.at.getTime());
              if (next) {
                target.snapshot = { ...target.snapshot, runtimeContext: next.state, ...(next.revised ? { separators: next.revised } : {}) };
                if (event.harnessSessionId) target.runtimeSessionId = event.harnessSessionId;
                if (next.separator) {
                  appendTurnSeparator(target, next.separator);
                  separators.push(next.separator);
                }
                snapshot = target.snapshot;
                await this.uow.turns.save(target);
              }
            }
          } else {
            await this.apply(event);
          }
          await this.pulse(event.at);
          await this.uow.events.mark(this.turnId, event.seq, event.kind);
          written.push(event);
        }
        await this.uow.commit();
      } catch (error) {
        const waited = performance.now() - first;
        const delay = this.busy(error) && !this.cancelled() ? nextBusyDelay(this.retry, attempt, waited) : null;
        if (delay !== null) {
          await this.uow.rollback();
          hostLog(HostLogLevel.Warn, HostLogKind.JournalRetry, {
            turnId: this.turnId,
            attempt: attempt + 1,
            waitedMs: Math.round(waited),
            nextDelayMs: delay,
            holder: (error as { holder?: string | null }).holder ?? null,
          });
          attempt += 1;
          if (await this.sleep(delay)) continue;
        }
        if (!isAbort(error)) {
          this.state.failed = error;
          this.state.hasFailed = true;
          this.batch = batchStep(this.batch, { kind: BatchEventKind.Fail, error }).state;
        }
        await this.uow.rollback();
        throw error;
      }
      if (snapshot) this.turn.snapshot = snapshot;
      for (const separator of separators) await this.scope.onSeparator?.(separator);
      break;
    }
    for (const event of written) {
      this.announce(event);
    }
  }

  private busy(error: unknown): boolean {
    // A narrow unit of work (a test double) may not offer the check.
    return typeof this.uow.leaseTimeout === "function" && this.uow.leaseTimeout(error);
  }

  private cancelled(): boolean {
    return this.state.abandoned || this.signal?.aborted === true;
  }

  /** Waits `ms`; false when the turn was cancelled or abandoned meanwhile. The timer is unref'd and checked at least every 250 ms. */
  private async sleep(ms: number): Promise<boolean> {
    const until = performance.now() + ms;
    while (!this.cancelled()) {
      const left = until - performance.now();
      if (left <= 0) return true;
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer);
          this.signal?.removeEventListener("abort", done);
          resolve();
        };
        const timer = setTimeout(done, Math.min(left, 250));
        timer.unref?.();
        this.signal?.addEventListener("abort", done, { once: true });
      });
    }
    return false;
  }

  private announce(event: AiAgentEvent): void {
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
  }

  private arm(): void {
    this.disarm();
    const timer = setTimeout(() => {
      this.timer = null;
      // A failure is stored in the state: the next commit(), flush() or reading() throws it.
      void this.lock.run(async () => {
        if (this.state.hasFailed || this.state.abandoned) return;
        await this.step({ kind: BatchEventKind.Flush });
      }).catch(() => undefined);
    }, this.flushMs);
    timer.unref?.();
    this.timer = timer;
  }

  private disarm(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** Writes the buffer first, under the lock: whatever runs next sees every event committed so far. */
  private async drain(): Promise<void> {
    await this.step({ kind: BatchEventKind.Flush });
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
        await this.drain();
      } catch {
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
      await this.drain();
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

  /** Observe phase boundaries without journaling every graph step or streaming delta. */
  readonly observeActivity: AiEventSink = async (event) => {
    let next: SessionActivity;
    switch (event.kind) {
      case AiAgentEventKind.GraphEntered:
      case AiAgentEventKind.GraphRouted: {
        const node = event.kind === AiAgentEventKind.GraphEntered ? event.node : event.toNode;
        if (node !== null && isFinishingNode(node)) next = SessionActivity.Background;
        else if (node === "generate") next = SessionActivity.Turn;
        else return;
        break;
      }
      case AiAgentEventKind.TurnEnded:
        next = SessionActivity.Background;
        break;
      // These events do not change the activity phase.
      case AiAgentEventKind.RequestReceived:
      case AiAgentEventKind.RequestRefused:
      case AiAgentEventKind.TurnStarted:
      case AiAgentEventKind.TurnSuspended:
      case AiAgentEventKind.TurnResumed:
      case AiAgentEventKind.ContextBuilding:
      case AiAgentEventKind.ContextBuilt:
      case AiAgentEventKind.SkillToolsChecked:
      case AiAgentEventKind.ModelRequested:
      case AiAgentEventKind.RuntimeUpdated:
      case AiAgentEventKind.ModelDelta:
      case AiAgentEventKind.ModelGenerated:
      case AiAgentEventKind.ModelRetrying:
      case AiAgentEventKind.ModelFailed:
      case AiAgentEventKind.ModelCacheMissSuspected:
      case AiAgentEventKind.MessageAppended:
      case AiAgentEventKind.ToolCallsRequested:
      case AiAgentEventKind.ToolApprovalRequested:
      case AiAgentEventKind.ToolApprovalAccepted:
      case AiAgentEventKind.ToolApprovalDenied:
      case AiAgentEventKind.AskRequested:
      case AiAgentEventKind.AskAnswered:
      case AiAgentEventKind.AskDeclined:
      case AiAgentEventKind.AskExpired:
      case AiAgentEventKind.PermissionRequested:
      case AiAgentEventKind.PermissionApproved:
      case AiAgentEventKind.PermissionDenied:
      case AiAgentEventKind.ToolStarted:
      case AiAgentEventKind.ToolRepairRequested:
      case AiAgentEventKind.ToolRepaired:
      case AiAgentEventKind.ToolResult:
      case AiAgentEventKind.ToolRedacted:
      case AiAgentEventKind.ToolMockApplied:
      case AiAgentEventKind.GraphExited:
      case AiAgentEventKind.GraphBudgetChecked:
      case AiAgentEventKind.OperationStarted:
      case AiAgentEventKind.OperationCompleted:
      case AiAgentEventKind.OperationFailed:
      case AiAgentEventKind.OperationSkipped:
      case AiAgentEventKind.ControlAccepted:
      case AiAgentEventKind.ControlApplied:
      case AiAgentEventKind.ControlRejected:
      case AiAgentEventKind.JobStarted:
      case AiAgentEventKind.JobSettled:
      case AiAgentEventKind.HookStarted:
      case AiAgentEventKind.HookCompleted:
      case AiAgentEventKind.HookFailed:
        return;
      default:
        return assertNever(event, "activity event");
    }
    if ((this.turn.snapshot["activity"] ?? SessionActivity.Turn) === next) return;
    const snapshot = { ...this.turn.snapshot, activity: next };
    // Drain earlier writes under the journal lock. Only a committed change can refresh the UI.
    if (await this.reading((unit) => unit.turns.updateActivity(this.turn, snapshot))) {
      this.turn.snapshot = snapshot;
    }
  };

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
        if (event.purpose === AiModelPurpose.Turn) await this.coverCurrentHarnessRequest();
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
      harness: this.turn.harness,
      context: event.context,
    });
  }

  private async steerApplied(event: AiControlAppliedEvent): Promise<void> {
    const ref = String(event.ref);
    if (!UUID.test(ref)) {
      return;
    }
    const request = await this.uow.requests.get(ref);
    if (request === null || request.state !== SessionRequestState.Queued) {
      return;
    }
    let attempt;
    try {
      attempt = requestAttempt(request);
    } catch {
      return;
    }
    if (attempt.state !== RequestAttemptState.None) {
      if (attempt.state !== RequestAttemptState.Accepted) {
        return;
      }
      if (
        attempt.sessionId !== this.sessionId ||
        attempt.requestId !== request.id ||
        attempt.turnId !== this.turnId ||
        attempt.owner !== this.owner
      ) {
        return;
      }
      const next = requestAttemptStep(attempt, {
        kind: RequestAttemptEventKind.Apply,
        sessionId: attempt.sessionId,
        requestId: attempt.requestId,
        turnId: attempt.turnId,
        attemptId: attempt.attemptId,
        owner: attempt.owner,
      });
      if (next === null) {
        return;
      }
      request.options = withRequestAttempt(request.options, next);
    }
    request.appliedToTurnId = this.turnId;
    request.appliedAt = event.at;
    await this.uow.requests.move(request, RequestEventKind.Apply);
  }

  async record(message: AiMessage): Promise<void> {
    await this.lock.run(async () => {
      if (this.state.hasFailed) {
        throw this.state.failed;
      }
      await this.drain();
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
      await this.drain();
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

  /** Stores a compact block of the timeline and commits it. */
  async recordCompactBlock(block: CompactBlockToSave): Promise<string | null> {
    return await this.lock.run(async () => {
      this.refuse();
      await this.drain();
      try {
        const id = await recordCompactBlock(this.scope, block);
        await this.uow.commit();
        return id;
      } catch (error) {
        await this.uow.rollback();
        throw error;
      }
    });
  }

  /** Keeps a message of a compaction made by hand and adds its separator. */
  async recordCompaction(message: AiMessage): Promise<void> {
    await this.record(message);
    await this.lock.run(async () => {
      await this.compacted(message);
      await this.uow.commit();
    });
  }

  async compactionMemories(turnIds: readonly string[]) {
    return await this.reading(async () => await memoriesOfTurns(this.scope, turnIds));
  }

  /** Keeps what a turn summary call made for a turn of this session, and commits it. Parallel calls take turns. */
  async recordTurnSummary(record: TurnSummaryRecord): Promise<TurnSummaryRecorded> {
    return await this.lock.run(async () => {
      this.refuse();
      await this.drain();
      try {
        const recorded = await recordTurnSummary(this.scope, record, this.now());
        await this.uow.commit();
        return recorded;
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
    await this.compacted(event.message);
    await this.captureHarnessSession(event.message);
    if (event.message.role === AiRole.ASSISTANT && event.message.id !== null) {
      await this.advanceHarnessCoverage(event.message.id);
    }
  }

  private harnessSessionKey() {
    const harnessId = this.turn.harness;
    const timelineId = this.scope.policy.timelineId;
    return harnessId === null || timelineId === null ? null : { tenant: this.tenant, sessionId: this.sessionId, timelineId, harnessId };
  }

  /** The native session identity is journaled with the harness_run fact, in the same transaction as its message. */
  private async captureHarnessSession(message: AiMessage): Promise<void> {
    const key = this.harnessSessionKey();
    const report = aiMessageExtensions(message, AiHarnessRunExtension).findLast((run) => run.harness === key?.harnessId && run.sessionId !== null);
    const cwd = this.turn.snapshot["harness_cwd"];
    if (key === null || report?.sessionId === null || report === undefined || typeof cwd !== "string") return;
    await this.uow.harnessSessions.upsert(key, { nativeSessionId: report.sessionId, cwd });
    if (this.turn.runtimeSessionId !== report.sessionId) {
      this.turn.runtimeSessionId = report.sessionId;
      await this.uow.turns.save(this.turn);
    }
  }

  private async coverCurrentHarnessRequest(): Promise<void> {
    const request = (await this.uow.messages.ofTurns([this.turnId])).findLast((row) => row.message.role === AiRole.USER && row.message.id !== null);
    if (request?.message.id !== null && request?.message.id !== undefined) {
      await this.advanceHarnessCoverage(request.message.id);
    }
  }

  /** Coverage advances only for messages the native harness demonstrably received. */
  private async advanceHarnessCoverage(messageId: string): Promise<void> {
    const key = this.harnessSessionKey();
    const cwd = this.turn.snapshot["harness_cwd"];
    if (key === null || typeof cwd !== "string") return;
    const current = await this.uow.harnessSessions.find(key);
    if (current === null || current.cwd !== cwd) return;
    await this.uow.harnessSessions.updateCoverage(key, {
      nativeSessionId: current.nativeSessionId,
      cwd: current.cwd,
      coveredThroughMessageId: current.coveredThroughMessageId,
    }, messageId);
  }

  /** The journal saves its own copy of the turn later, so the copy takes the separators too. */
  private async compacted(message: AiMessage): Promise<void> {
    const separators = await projectCompaction(this.scope, message);
    if (separators !== null) {
      this.turn.snapshot = { ...this.turn.snapshot, separators };
    }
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
