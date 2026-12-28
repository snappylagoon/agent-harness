import type { z } from "zod";

import { AsyncLock } from "@agent-harness/core/Async";
import type { AiCaller } from "@agent-harness/core/Authoring";
import type { IClock } from "@agent-harness/core/Clock";
import {
  AI_AGENT_EVENT_KINDS,
  AiEventClass,
  EVENT_CLASS,
  aiEventMessageRef,
} from "./Kinds";
import type { AiAgentEvent, AiAgentEventKind } from "./Kinds";


export type AiEventSink = (event: AiAgentEvent) => void | Promise<void>;

export class AiCommitError extends Error {
  readonly event: AiAgentEvent;

  constructor(event: AiAgentEvent, cause: unknown) {
    const why = cause instanceof Error ? cause.message : String(cause);
    super(`the commit sink failed on ${event.kind} seq ${event.seq}: ${why}`, { cause });
    this.name = "AiCommitError";
    this.event = event;
  }
}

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

export function onKind(
  kind: AiAgentEventKind | string,
  handler: AiEventSink,
  nodes?: Iterable<string> | null,
): AiEventSink {
  const only = nodes === undefined || nodes === null ? null : new Set(nodes);
  return onKinds([kind], handler, only === null ? null : (event) => "node" in event && typeof event.node === "string" && only.has(event.node));
}

export type AiAnyEventDefinition = { readonly kind: AiAgentEventKind; readonly schema: z.ZodType };

type Stamped = "id" | "agentId" | "conversationId" | "caller" | "turnId" | "seq" | "at" | "kind";

export type AiEventPayload<D extends AiAnyEventDefinition> = Omit<z.input<D["schema"]>, Stamped>;

export type AiEmitterOptions = {
  readonly agentId: string;
  readonly turnId: string;
  readonly clock: IClock;
  readonly sinks?: readonly AiEventSink[];
  readonly commit?: AiEventSink | null;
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

  bindCaller(caller: AiCaller | null): void {
    this.callerOfTurn = caller;
  }

  bind(conversationId: string): void {
    this.conversation = conversationId;
  }

  get seq(): number {
    return this.last;
  }

  async emit<D extends AiAnyEventDefinition>(
    definition: D,
    payload: AiEventPayload<D>,
    options: { readonly validated?: boolean } = {},
  ): Promise<z.infer<D["schema"]>> {
    return this.lock.run(async () => (await this.deliver(definition, payload, options.validated === true)) as z.infer<D["schema"]>);
  }

  async emitWhile<D extends AiAnyEventDefinition>(
    open: () => boolean,
    definition: D,
    payload: AiEventPayload<D>,
  ): Promise<z.infer<D["schema"]> | null> {
    return this.lock.run(async () => (open() ? ((await this.deliver(definition, payload)) as z.infer<D["schema"]>) : null));
  }

  private async deliver(definition: AiAnyEventDefinition, payload: object, validated = false): Promise<AiAgentEvent> {
    this.last += 1;
    const stamp = {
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
        throw new AiCommitError(event, error);
      }
    }
    for (const sink of this.sinks) {
      try {
        await sink(event);
      } catch (error) {
        console.error(`an event sink threw on ${event.kind} seq ${event.seq}`, error);
      }
    }
    return event;
  }
}
