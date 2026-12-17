import type { z } from "zod";

import { AsyncLock } from "@agent-harness/core/Async";
import type { AiCaller } from "@agent-harness/core/Caller";
import type { IClock } from "@agent-harness/core/Clock";
import {
  AI_AGENT_EVENT_KINDS,
  AiEventClass,
  EVENT_CLASS,
  aiEventMessageRef,
} from "./Kinds";
import type { AiAgentEvent, AiAgentEventKind } from "./Kinds";

/**
 * `AiEmitter`: the one way a node reports: `await emitter.emit(AiTurnStartedEvent, { step })`.
 *
 * It is the seam the bus plugs into. The emitter fills in what a node never knows (`agentId`, `turnId`, `seq` and `at`),
 * builds the event through its schema, and awaits every sink in the order they were added. `seq` continues from where the
 * run was told to start, so a resumed turn carries on numbering.
 *
 * A **commit** event (`EVENT_CLASS`) goes first to the commit sink, awaited, and only then to the observers. If the commit
 * sink throws, the event is not delivered to anyone else and `AiCommitError` is thrown out of `emit`, so the run stops
 * there and its caller sees what failed: nothing is retried, and nothing is recorded that the commit sink did not accept.
 * An **observe** event goes to the observers alone, and an observer that throws is logged and skipped. With no commit
 * sink, a commit event is delivered like any other.
 *
 * Python's `await emitter(AiTurnStartedEvent, step=...)` is `await emitter.emit(AiTurnStartedEvent, { step })`.
 */

/** A listener: sync or async. */
export type AiEventSink = (event: AiAgentEvent) => void | Promise<void>;

/**
 * The commit sink refused an event, so the turn cannot go on: the record would be missing a step the run took. Thrown out
 * of the run, never returned as a response. `event` is what it refused and `cause` is why. A failure of the
 * infrastructure, not of the graph: see `AiGraphError`.
 */
export class AiCommitError extends Error {
  readonly event: AiAgentEvent;

  constructor(event: AiAgentEvent, cause: unknown) {
    const why = cause instanceof Error ? cause.message : String(cause);
    super(`the commit sink failed on ${event.kind} seq ${event.seq}: ${why}`, { cause });
    this.name = "AiCommitError";
    this.event = event;
  }
}

/**
 * A sink that hands `handler` only the events of `kinds`, and of those, only the ones `where` accepts. Every filtered
 * subscription (`onTurnEnd`, `onToolResult`, ...) is this with a predicate; a kind that does not exist is refused now, not
 * left to never fire.
 */
export function onKinds(
  kinds: Iterable<AiAgentEventKind | string>,
  handler: AiEventSink,
  where?: ((event: AiAgentEvent) => boolean) | null,
): AiEventSink {
  const wanted = new Set<string>();
  for (const kind of kinds) {
    if (!AI_AGENT_EVENT_KINDS.has(kind)) {
      throw new Error(`${JSON.stringify(kind)} is not an event kind`);
    }
    wanted.add(kind);
  }
  return async (event: AiAgentEvent): Promise<void> => {
    if (!wanted.has(event.kind) || (where !== undefined && where !== null && !where(event))) {
      return;
    }
    await handler(event);
  };
}

/**
 * `onKinds` for one kind, and with `nodes`, only the events of those graph nodes: what `onNodeEnter` / `onNodeExit` are.
 */
export function onKind(
  kind: AiAgentEventKind | string,
  handler: AiEventSink,
  nodes?: Iterable<string> | null,
): AiEventSink {
  const only = nodes === undefined || nodes === null ? null : new Set(nodes);
  return onKinds([kind], handler, only === null ? null : (event) => "node" in event && typeof event.node === "string" && only.has(event.node));
}

/** What an emitted event's definition is: its `kind` and the schema it is built through. */
export type AiAnyEventDefinition = { readonly kind: AiAgentEventKind; readonly schema: z.ZodType };

/** The fields the emitter stamps: a payload never carries them. */
type Stamped = "id" | "agentId" | "conversationId" | "caller" | "turnId" | "seq" | "at" | "kind";

/** What a node says of an event: its fields, without the stamp. */
export type AiEventPayload<D extends AiAnyEventDefinition> = Omit<z.input<D["schema"]>, Stamped>;

export type AiEmitterOptions = {
  readonly agentId: string;
  readonly turnId: string;
  readonly clock: IClock;
  readonly sinks?: readonly AiEventSink[];
  readonly commit?: AiEventSink | null;
  /** The last `seq` already emitted: numbering carries on from it. */
  readonly seq?: number;
  readonly conversationId?: string | null;
  readonly caller?: AiCaller | null;
};

export class AiEmitter {
  private conversation: string | null;

  private callerOfTurn: AiCaller | null;

  private readonly agentId: string;

  private readonly turn: string;

  private readonly clock: IClock;

  private readonly sinks: AiEventSink[];

  private readonly commit: AiEventSink | null;

  private last: number;

  private readonly lock = new AsyncLock();

  constructor(options: AiEmitterOptions) {
    this.conversation = options.conversationId ?? null;
    this.callerOfTurn = options.caller ?? null;
    this.agentId = options.agentId;
    this.turn = options.turnId;
    this.clock = options.clock;
    this.sinks = [...(options.sinks ?? [])];
    this.commit = options.commit ?? null;
    this.last = options.seq ?? 0;
  }

  /** Deliver to `sink` too, from the next event on. */
  addSink(sink: AiEventSink): void {
    this.sinks.push(sink);
  }

  get turnId(): string {
    return this.turn;
  }

  get conversationId(): string | null {
    return this.conversation;
  }

  get caller(): AiCaller | null {
    return this.callerOfTurn;
  }

  /** Whom every event from here on is for: known once the request is read, before the first event. */
  bindCaller(caller: AiCaller | null): void {
    this.callerOfTurn = caller;
  }

  /** The conversation every event from here on belongs to: known once the request is read, before the first event. */
  bind(conversationId: string): void {
    this.conversation = conversationId;
  }

  /** The last `seq` emitted; the starting value when nothing has been. */
  get seq(): number {
    return this.last;
  }

  /**
   * Stamp, then deliver, as one step: concurrent emitters (side calls, nodes run together) are delivered in `seq` order,
   * so a commit sink sees each seq only after the one before it (a sink must not emit).
   */
  async emit<D extends AiAnyEventDefinition>(
    definition: D,
    payload: AiEventPayload<D>,
    options: { readonly validated?: boolean } = {},
  ): Promise<z.infer<D["schema"]>> {
    return this.lock.run(async () => (await this.deliver(definition, payload, options.validated === true)) as z.infer<D["schema"]>);
  }

  /**
   * `emit`, but only if `open()` is still true once the event's turn at the lock comes: an event that waited behind others
   * is dropped when the thing it announces is over (a `job.settled` queued behind `turn.ended` must not follow it).
   * Returns `null` when dropped.
   */
  async emitWhile<D extends AiAnyEventDefinition>(
    open: () => boolean,
    definition: D,
    payload: AiEventPayload<D>,
  ): Promise<z.infer<D["schema"]> | null> {
    return this.lock.run(async () => (open() ? ((await this.deliver(definition, payload)) as z.infer<D["schema"]>) : null));
  }

  /**
   * `validated`: the payload's parts were each built from their own schema by the caller (a `model.delta` batch), so the
   * whole is not parsed again: every field the schema would add or default is stamped here, and the result is frozen like a parsed one.
   */
  private async deliver(definition: AiAnyEventDefinition, payload: object, validated = false): Promise<AiAgentEvent> {
    this.last += 1;
    // validated field by field against the definition's schema: the payload's types are the event's to check
    const stamp = {
      // one turn, one seq: unique, and the same again on a resume
      id: `${this.turn}:${this.last}`,
      agentId: this.agentId,
      conversationId: this.conversation,
      caller: this.callerOfTurn,
      turnId: this.turn,
      seq: this.last,
      at: this.clock.now(),
    };
    let event = (validated ? Object.freeze({ ...stamp, kind: definition.kind, messageId: null, ...payload }) : definition.schema.parse({ ...stamp, ...payload })) as AiAgentEvent;
    const about = aiEventMessageRef(event);
    if (event.messageId === null && about !== null) {
      event = Object.freeze({ ...event, messageId: about }) as AiAgentEvent;
    }
    if (this.commit !== null && EVENT_CLASS[event.kind] === AiEventClass.Commit) {
      try {
        await this.commit(event);
      } catch (error) {
        // the record cannot be trusted past this event: stop the run
        throw new AiCommitError(event, error);
      }
    }
    for (const sink of this.sinks) {
      try {
        await sink(event);
      } catch (error) {
        // an observer's failure is its own; the run goes on
        console.error(`an event sink threw on ${event.kind} seq ${event.seq}`, error);
      }
    }
    return event;
  }
}
