import type { AiCaller } from "@agent-harness/core/Caller";
import {
  RequestAppliedEventSchema,
  RequestQueuedEventSchema,
  SessionCreatedEventSchema,
  SessionStateChangedEventSchema,
  TurnAppendedEventSchema,
  TurnClaimedEventSchema,
  TurnPersistedEventSchema,
  TurnPreparedEventSchema,
} from "./Events";
import type { TraceEvent } from "./Events";
import type { Session } from "./records/Session";
import type { SessionRequest } from "./records/Request";
import type { SessionTurn, SessionTurnTrace } from "./records/Turn";
import { readTrace, traceSettings, traceWriterFor } from "./Trace";
import type { TraceSettings, TraceWriter } from "./Trace";
import { causeOfRow } from "./TurnCause";

/**
 * `TurnEvents`: the session layer's events of one run of a turn, numbered in the turn's one `seq`.
 *
 * A turn's trace reads from the request to the response (`Events.ts`). The runner makes one `TurnEvents` when it opens the
 * turn's trace span, and:
 *
 * 1. **before the loop** writes what happened to the turn until now, from the rows, each with the row's own time: the
 *    session made (its first turn only), the requests it was made from, the turn written, the turn claimed; then, once the
 *    agent is built, the turn prepared;
 * 2. **starts the loop after them**: `agent.request(..., { turnId, seq: events.seq })`, and watches the loop's events
 *    (`saw`), so it knows the last number the loop used;
 * 3. **after the loop** writes what it stored: `turn.persisted`, and `session.state_changed` when the run changed the
 *    session's state. The close paths do this before they commit, and `flush` the trace, so a reader that sees the turn
 *    ended finds all of it.
 *
 * A turn that waits for a person ends this run without `turn.persisted`. Its high-water `seq` is kept in the stored
 * suspension (`AiSuspension.seq`), so the run that takes it up numbers on from there. A turn the sweeper closes after its
 * process died gets its `turn.persisted` from `sweepPersisted`, in a part of the sweeper's own.
 *
 * Writing never breaks a turn: a sink that fails is logged and skipped, as the trace writer itself is best effort.
 *
 * `emit` takes the event's schema (`TurnPersistedEventSchema`: the Python passed the class) and the fields beside the
 * envelope, which it fills.
 */

export type Sink = (event: TraceEvent) => void | Promise<void>;

/** What `emit` builds an event with: any of the session layer's event schemas. */
export type SessionEventSchema = { parse(data: unknown): TraceEvent };

export type TurnEventsOptions = {
  readonly caller: AiCaller | null;
  readonly now: () => Date;
  readonly sinks?: readonly Sink[];
  readonly tracer?: TraceWriter | null;
  readonly seq?: number;
};

export class TurnEvents {
  private readonly session: Session;
  private readonly turnIdText: string;
  private readonly caller: AiCaller | null;
  private readonly clock: () => Date;
  private readonly sinks: Sink[];
  private readonly tracer: TraceWriter | null;
  private last: number;

  constructor(session: Session, turn: SessionTurn, options: TurnEventsOptions) {
    this.session = session;
    this.turnIdText = String(turn.id);
    this.caller = options.caller;
    this.clock = options.now;
    this.sinks = [...(options.sinks ?? [])];
    this.tracer = options.tracer ?? null;
    this.last = options.seq ?? 0;
  }

  /** The last number used in the turn, by either layer. */
  get seq(): number {
    return this.last;
  }

  get turnId(): string {
    return this.turnIdText;
  }

  now(): Date {
    return this.clock();
  }

  async emit(
    schema: SessionEventSchema,
    fields: Readonly<Record<string, unknown>> = {},
    options: { readonly at?: Date | null } = {},
  ): Promise<void> {
    this.last += 1;
    const event = schema.parse({
      id: `${this.turnIdText}:${this.last}`,
      agentId: this.session.agentRef,
      conversationId: this.session.id.replaceAll("-", ""),
      caller: this.caller,
      turnId: this.turnIdText,
      seq: this.last,
      at: options.at ?? this.clock(),
      sessionId: String(this.session.id),
      ...fields,
    });
    for (const sink of this.sinks) {
      try {
        await sink(event);
      } catch (error) {
        console.warn(`a sink refused ${event.kind} of turn ${this.turnIdText}`, error);
      }
    }
  }

  /** A sink for the loop's run: the loop numbers its own events, and the next session event goes after them. */
  readonly saw = async (event: TraceEvent): Promise<void> => {
    this.last = Math.max(this.last, event.seq);
  };

  /** Write out what the trace holds: the turn's end must be in the trace before it is committed. */
  async flush(): Promise<void> {
    if (this.tracer !== null) {
      try {
        await this.tracer.close();
      } catch (error) {
        console.warn(`the trace of turn ${this.turnIdText} could not be flushed`, error);
      }
    }
  }

  async persisted(turn: SessionTurn): Promise<void> {
    await this.emit(TurnPersistedEventSchema, persistedFields(turn), { at: turn.endedAt });
  }

  async stateChanged(before: string, after: string): Promise<void> {
    if (before !== after) {
      await this.emit(SessionStateChangedEventSchema, { fromState: before, toState: after });
    }
  }
}

export function persistedFields(turn: SessionTurn): Record<string, unknown> {
  return {
    state: turn.state,
    inputTokens: turn.inputTokens,
    outputTokens: turn.outputTokens,
    cacheReadTokens: turn.cacheReadTokens,
    cacheWriteTokens: turn.cacheWriteTokens,
    steps: turn.stepsCount,
    toolCalls: turn.toolCallsCount,
    durationMs: turn.durationMs,
    waitedMs: turn.waitedMs,
    costUsd: turn.costUsd,
    errorCode: turn.errorCode,
    errorMessage: turn.errorMessage,
    cause: causeOfRow(turn),
  };
}

export type BeforeTheLoopOptions = {
  readonly firstOfSession: boolean;
  readonly requests: readonly SessionRequest[];
  readonly queuedAt: Date | null;
  readonly attempt: number;
  readonly inline: boolean;
};

/**
 * What happened to the turn before this run took it, from the rows: on its first run, the session (when this is the
 * session's first turn), the requests it was made from and the turn written; on every run, the claim.
 */
export async function beforeTheLoop(
  events: TurnEvents,
  session: Session,
  turn: SessionTurn,
  options: BeforeTheLoopOptions,
): Promise<void> {
  const claimedAt = options.attempt === 1 ? turn.startedAt : null;
  if (options.attempt === 1) {
    if (options.firstOfSession) {
      await events.emit(
        SessionCreatedEventSchema,
        {
          sessionType: session.sessionType,
          ownerId: session.ownerId,
          trigger: session.trigger,
          source: session.source,
          labels: { ...session.labels },
          idempotencyKey: session.idempotencyKey,
          parentSessionId: session.parentSessionId ? String(session.parentSessionId) : null,
          parentTurnId: session.parentTurnId ? String(session.parentTurnId) : null,
        },
        { at: session.createdAt },
      );
    }
    for (const request of options.requests) {
      await events.emit(
        RequestQueuedEventSchema,
        {
          requestId: String(request.id),
          requestKind: request.kind,
          disposition: request.disposition,
          authorId: request.authorId,
          authorKind: request.authorKind,
          position: request.seq,
        },
        { at: request.createdAt },
      );
    }
    for (const request of options.requests) {
      await events.emit(
        RequestAppliedEventSchema,
        {
          requestId: String(request.id),
          coalescedInto: request.coalescedIntoId ? String(request.coalescedIntoId) : null,
        },
        { at: request.appliedAt },
      );
    }
    await events.emit(
      TurnAppendedEventSchema,
      {
        depth: turn.depth,
        timelineId: String(turn.originTimelineId),
        parentTurnId: turn.parentTurnId ? String(turn.parentTurnId) : null,
        // a turn its own request runs is written running
        state: options.inline ? "running" : "pending",
        metadata: { ...turn.metadata },
      },
      { at: options.queuedAt ?? claimedAt },
    );
  }
  const claimed = claimedAt ?? events.now();
  const waited =
    !options.inline && options.queuedAt !== null ? Math.trunc(claimed.getTime() - options.queuedAt.getTime()) : 0;
  await events.emit(
    TurnClaimedEventSchema,
    { worker: turn.claimedBy, queuedMs: Math.max(waited, 0), attempt: options.attempt },
    { at: claimed },
  );
}

/** `turn.prepared`: settings resolved and the agent built (`TurnPreparedEventSchema`'s fields). */
export async function prepared(events: TurnEvents, fields: Readonly<Record<string, unknown>>): Promise<void> {
  await events.emit(TurnPreparedEventSchema, fields);
}

/**
 * `turn.persisted` for a turn the sweeper closed: its process is gone, so the last number is read back from what that
 * process flushed, and the line goes in a part of the sweeper's own under the same span. Nothing where this process writes
 * no trace (`write: false`: the runtime does, and the store is read-only here).
 */
export async function sweepPersisted(
  trace: TraceSettings,
  session: Session,
  turn: SessionTurn,
  span: SessionTurnTrace,
  options: { readonly now: Date },
): Promise<void> {
  if (!traceSettings(trace).write) {
    return;
  }
  try {
    let last = 0;
    for await (const line of readTrace(trace.store, span.blobRef)) {
      last = Math.max(last, Number(line.e["seq"] ?? 0));
    }
    const writer = traceWriterFor({ ...trace, writer: "sweeper" }, span.blobRef);
    const events = new TurnEvents(session, turn, {
      caller: null,
      now: () => options.now,
      sinks: [writer.sink],
      tracer: writer,
      seq: last,
    });
    await events.persisted(turn);
    await events.flush();
  } catch (error) {
    console.warn(`the sweeper could not write the end of turn ${turn.id} to its trace`, error);
  }
}
