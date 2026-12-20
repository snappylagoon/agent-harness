/**
 * The journal: the loop's commit events, as the rows of one turn.
 *
 * It is the commit sink of an `AiAgent` (`new AiAgent({ commit: journal.commit })`), awaited before the loop goes on: when
 * `commit` returns, the rows are committed, and when it throws the turn stops (`AiCommitError`) with nothing recorded that
 * the journal did not accept. Only commit events reach it; the observe events (deltas, graph moves, budget checks) never do.
 *
 * **One event, one transaction, and one failure.** The rows an event makes, and its `(turnId, seq)` marker, are written and
 * committed together, so an event delivered twice is a no-op and a failure leaves no half-written row. After a failure the
 * journal refuses every later event with that same error: the loop may still be unwinding, and the rollback has expired the
 * rows the journal held. `seq` has gaps by design: an observe event takes a number the journal never sees.
 *
 * What each commit event writes:
 *
 * | Event | Rows |
 * |---|---|
 * | `message.appended` | a `SessionMessage`: the user's message, the model's, a tool's result, and every `step` record; the first one a model is told also makes the turn's `first` edge (`TurnEdges.ts`), queued for embedding when the host has a search model |
 * | `tool.calls_requested` | a `SessionToolCall` per call, at `pending` |
 * | any event carrying a call (`tool.approval_*`, `tool.started`, `tool.result`, `ask.*`, `permission.*`) | the call's row, to the state, deadline and result the event carries |
 * | `tool.repaired` | the call that worked, with `repairOf` naming the call it replaced |
 * | `turn.started` | `startedAt`, when the turn does not have one |
 * | `tool.approval_requested` | the turn `awaiting_approval` (held: its process waits on a person), until every ask it holds is decided |
 * | `model.generated` | a `SessionMessageUsage` and its priced items (`Usage.ts`): every purpose, the turn's answers and its side calls |
 * | `operation.completed`, `operation.failed`, `operation.skipped` | the run record (`OperationRuns.ts`): a `SessionOperationRun`, its `SessionOperationAttempt`s, one usage-ledger row per attempt (purpose the operation's id), and the projection the run makes (below) |
 *
 * It is also the agent's pricer (`cost`, `IAiPricer`): the loop asks what a call cost, at the same prices, to count it
 * against `budget.maxCostUsd`.
 *
 * `request.received`, `context.built`, `model.requested` and the control events write no relational row: they are the
 * trace, which a later span writer (JSONL to blob storage) takes. The turn's own terminal state, its tokens and its cost
 * are not here either: they are written by the turn runner from the run's return value, never from an event.
 *
 * **What a run projects, by its operation** (`JournalPolicy`, from `SessionGraphKind.projects` and the turn's settings; the table is in
 * `JournalProjection.ts`): `title.generate` the session's title (`title`, `title_run_id`), `memory.extract` the `SessionMemory` rows,
 * `summaries.session` a `SessionSummary` revision, `summaries.turn` a `SessionTurnSummary`. The other operations' runs are the record
 * itself. The step records the graph appends (`AiTitled` ...) stay in the transcript for the context and project into nothing.
 */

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
} from "@agent-harness/agent/events/Kinds";
import type { AiToolCall } from "@agent-harness/agent/tools/Call";
import { AsyncLock } from "@agent-harness/core/Async";
import { isOperationId, type AiMessage, type AiContextComponent } from "@agent-harness/core";
import type { OperationAttempt, OperationRun } from "@agent-harness/core/operations/Run";
import type { AiUsage } from "@agent-harness/core/generation/index";
import { SessionConflict } from "./Errors";
import { JournalHeartbeat, type HeartbeatHooks, type StartHeartbeatOptions } from "./JournalHeartbeat";
import { type JournalPolicy, newJournalPolicy } from "./JournalPolicy";
import type { ProjectionScope } from "./JournalProjection";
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
import { startsTurn, writeFirstEdge } from "./TurnEdges";
import { priceUsage, recordUsage } from "./Usage";
import type { OfferingPrices } from "./Usage";

/** The commands that steer a running turn. */
export const STEERS: readonly string[] = [AiAgentCommandName.Inject, AiAgentCommandName.Redirect];

/** How often a busy turn notes that it is alive in the transaction of an event. */
const PULSE_SECONDS = 1.0;

const UUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;

/**
 * The commit sink for one turn: `session` and `turn` are the rows the events are about.
 *
 * The unit of work is the caller's, and each commit ends its transaction, so what it loaded must stay usable after a
 * commit (the rows are plain values here: a rollback expires nothing).
 */
export class SessionJournal implements IAiPricer {
  /** The commit sink to hand the agent: `new AiAgent({ commit: journal.commit })`. */
  readonly commit: AiEventSink = async (event: AiAgentEvent): Promise<void> => {
    await this.handle(event);
  };

  private readonly uow: ISessionUnitOfWork;
  private readonly turn: SessionTurn;
  // What the journal needs to know of the rows it holds, kept as plain values.
  private started: boolean;
  private readonly sessionId: string;
  // When each call in flight was asked.
  private readonly requested = new Map<string, { readonly at: Date; readonly composition: readonly AiContextComponent[] | null }>();
  private readonly turnId: string;
  // Whether the journal failed or was abandoned, and the turn's clock: shared with the beat.
  private readonly state: JournalState;
  // The unit of work takes one operation at a time: the loop's events and the runner's heartbeat both write through it, so
  // they take turns.
  private readonly lock = new AsyncLock();
  private readonly beats: JournalHeartbeat;
  // The calls held for a person's answer: the turn is `awaiting_approval` while any is.
  private readonly asking = new Set<string>();
  // Whether the turn's row says `awaiting_approval` (a plain value).
  private awaiting = false;
  // What the projections read (the policy, the session's fields, the titles applied this turn).
  private readonly scope: ProjectionScope;
  // Whether the turn's first edge is known to be written (search: `TurnEdges.ts`).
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
      /** Write the turn's first edge (`TurnEdges.ts`); a journal made without it writes none (the turn runner asks for it). */
      readonly edges?: boolean;
      readonly embeddingModel?: string | null;
      readonly screen?: Screen | null;
      /** The catalogue's pricing of an address: a call to a model whose offering has pricing is priced by it, else by the tenant's list. */
      readonly offering?: OfferingPrices | null;
      /** Who asked for the summaries it projects: the graph's `Summarize` node (the default) or a person (`runSessionOperation`). */
      readonly summaryTrigger?: SummaryTrigger;
      /** Days an attempt keeps its `features` (`operationRetention`); 0 keeps none. */
      readonly operationRetention?: number;
      readonly hooks?: HookDispatcher | null;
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
    };
  }

  /** Apply one commit event: its rows and its marker, in one transaction. A failure is final for this journal. */
  async handle(event: AiAgentEvent): Promise<void> {
    await this.lock.run(async () => {
      if (this.state.hasFailed) {
        // The loop is unwinding: nothing more is written into a turn whose commit failed.
        throw this.state.failed;
      }
      if (this.state.abandoned) {
        throw new SessionConflict("turn_abandoned", "this turn was closed as abandoned while it was running");
      }
      try {
        if (await this.uow.events.applied(this.turnId, event.seq)) {
          // Delivered before: its rows are already there.
          await this.uow.commit();
          return;
        }
        await this.apply(event);
        await this.pulse(event.at);
        await this.uow.events.mark(this.turnId, event.seq, event.kind);
        await this.uow.commit();
      } catch (error) {
        if (!isAbort(error)) {
          // A cancellation is not a failure: the loop closes the turn and goes on emitting.
          this.state.failed = error;
          this.state.hasFailed = true;
        }
        // What was applied may have been rolled back: applying it again is harmless.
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

  /**
   * Note, in the transaction of an event, that the turn is alive: at most once a second, so a busy turn does not write its
   * heartbeat on every event.
   */
  private async pulse(at: Date): Promise<void> {
    const last = this.state.lastEventAt;
    if (last === null || (at.getTime() - last.getTime()) / 1000 >= PULSE_SECONDS) {
      this.state.lastEventAt = at;
      this.turn.lastEventAt = at;
      await this.uow.turns.touch(this.turn.id, at);
    }
  }

  /** Beat while the loop runs (`JournalHeartbeat.start`). */
  startHeartbeat(every: number, now: () => Date, options: StartHeartbeatOptions = {}): void {
    this.beats.start(every, now, options);
  }

  /** Stop beating, after a beat that is in the middle of its write (`JournalHeartbeat.stop`). */
  async stopHeartbeat(): Promise<void> {
    await this.beats.stop();
  }

  /** One beat (`JournalHeartbeat.pulse`). */
  async heartbeat(at: Date, options: HeartbeatHooks & { readonly write?: boolean; readonly signal?: AbortSignal } = {}): Promise<void> {
    await this.beats.pulse(at, options);
  }

  /**
   * The agent's `IAiPricer`: what a call cost at the tenant's prices, read in turn with the events' writes. Null once the
   * journal has failed (the turn is ending), when a price is missing, or when the read fails: a price is the budget's, and
   * the turn is not the pricer's to stop (the ledger still records the call at `model.generated`).
   */
  async cost(address: string, usage: AiUsage, at: Date): Promise<string | null> {
    return await this.lock.run(async () => {
      if (this.state.hasFailed || this.state.abandoned) {
        return null;
      }
      try {
        const offering = this.offering === null ? null : await this.offering(address);
        const cost = priceUsage({ usage, at, offering });
        // Ends the read, so the turn does not sit in an open transaction.
        await this.uow.commit();
        return cost;
      } catch (error) {
        console.warn(`pricing a call of turn ${this.turnId} failed`, error);
        await this.uow.rollback();
        return null;
      }
    });
  }

  /**
   * `read` on the unit of work, in turn with the events' writes and the beat (a tool's lookup while the loop runs), its
   * transaction ended after it: committed, or rolled back when it threw.
   */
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
        await this.uow.turns.personAsked(this.turn, "approval", event.ask.id);
        return;
      case AiAgentEventKind.ToolApprovalAccepted:
      case AiAgentEventKind.ToolApprovalDenied:
        await this.call(event.call);
        await this.decided(event.call.toolUseId);
        return;
      case AiAgentEventKind.AskRequested:
        // A question held for a person, as an approval is: answered by `answerTurn`.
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
        this.requested.set(requestKey(event.step, String(event.purpose), event.node), { at: event.at, composition: (event.composition as readonly AiContextComponent[] | null | undefined) ?? null });
        return;
      case AiAgentEventKind.ModelGenerated:
        await this.generated(event as AiModelGeneratedEvent);
        return;
      case AiAgentEventKind.OperationCompleted:
      case AiAgentEventKind.OperationFailed:
      case AiAgentEventKind.OperationSkipped:
        // one event, the whole run: the persister keeps it, its attempts, their ledger rows and what it projects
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


  /** A call (or a question, by its ask's id) is held for a person: the turn is `awaiting_approval`, in the event's transaction. */
  private async asked(toolUseId: string): Promise<void> {
    this.asking.add(toolUseId);
    if (!this.awaiting) {
      this.awaiting = true;
      await this.moved({ kind: TurnEventKind.HoldApproval, askAnnouncedSeparately: true });
    }
  }

  /** Move the turn by `event`; a turn that ended meanwhile (a sweeper, a cancel) stays as the database holds it, and the next beat learns it. */
  private async moved(event: TurnEvent): Promise<void> {
    if (!(await this.uow.turns.move(this.turn, event))) {
      await this.uow.turns.reload(this.turn);
    }
  }

  /** A held call is decided: the turn runs again once none is held. */
  private async decided(toolUseId: string): Promise<void> {
    this.asking.delete(toolUseId);
    if (this.asking.size === 0 && this.awaiting) {
      this.awaiting = false;
      await this.moved({ kind: TurnEventKind.ReleaseApproval });
    }
  }

  /** A generated message's usage and cost, at the price in force when it was generated (`Usage.ts`). */
  private async generated(event: AiModelGeneratedEvent): Promise<void> {
    if (isOperationId(String(event.purpose))) {
      // an operation's call is in the ledger through its run's attempt (one row each), not twice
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
    });
  }

  /**
   * The loop said a steer is in the transcript: the request that made it is `applied`, to this turn, in the same
   * transaction as the message. A steer the turn ended without applying stays `queued`, and is the next turn's message.
   */
  private async steerApplied(event: AiControlAppliedEvent): Promise<void> {
    const ref = String(event.ref);
    if (!UUID.test(ref)) {
      // A reference that is not a request's: the host's own.
      return;
    }
    const request = await this.uow.requests.get(ref);
    if (request !== null && request.state === SessionRequestState.Queued) {
      request.appliedToTurnId = this.turnId;
      request.appliedAt = event.at;
      await this.uow.requests.move(request, RequestEventKind.Apply);
    }
  }

  /**
   * Store a message the loop did not emit (the summary a person's `/compact` makes) in one transaction. It has no event, so there
   * is no marker: it is written once, by whoever made it.
   */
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
        // What was applied may have been rolled back: applying it again is harmless.
        await this.uow.rollback();
        throw error;
      }
    });
  }

  /**
   * An `operation.*` event's run, placed where it belongs: a node does not know the tenant, the session row or the branch, so the
   * journal of the turn says them (and that the run was in this turn).
   */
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

  /**
   * Keep a run that no event carried (what a harness with no graph has made after its turn): the same writes an `operation.*`
   * event makes, in one transaction. A run recorded before is left as it is.
   */
  async recordRun(run: OperationRun, attempts: readonly OperationAttempt[], at: Date): Promise<void> {
    await this.lock.run(async () => {
      if (this.state.hasFailed) {
        throw this.state.failed;
      }
      try {
        await recordOperationRun(this.scope, run, attempts, at);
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
  }

  private async store(message: AiMessage): Promise<void> {
    const sequence = await this.uow.messages.count(this.turnId);
    await this.uow.messages.append(sessionMessageOf(this.turnId, sequence, message));
    await this.begin(message);
  }

  /**
   * The turn's first edge, in the transaction of the message it points at: the first message a model is told, once. A turn
   * taken up again (a resume) finds its edge already there.
   */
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

function requestKey(step: number, purpose: string, node: string | null): string {
  return JSON.stringify([step, purpose, node]);
}
