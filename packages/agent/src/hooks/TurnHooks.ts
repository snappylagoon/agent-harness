import { HookStatus } from "./Descriptor";
import type { HookFields } from "./Descriptor";
import { HookDispatcher, HookKind, NO_VERDICT } from "./Dispatcher";
import type { HookRecorder, HookVerdict } from "./Dispatcher";
import { HOOK_EVENTS } from "./events/index";
import { requireHookEvent } from "./Names";
import type { HookEventName } from "./Names";
import type { HookContext, HookPayload } from "./Payload";

/** How long the end of a turn waits for the observe deliveries still queued for it. */
export const HOOK_SETTLE_MS = 250;

export type TurnHooksOptions = {
  readonly dispatcher: HookDispatcher | null;
  readonly context: HookContext;
  readonly now: () => Date;
  /** The last `seq` of the turn, for an event that is not itself a loop event. */
  readonly seq?: () => number | null;
  /** Where this turn's `hook.*` invocations are recorded: the turn's event sink. */
  readonly record?: HookRecorder | null;
  readonly settleMs?: number;
  /** Set when the turn is a delegate's (a child session): the exit gate is then `subagent_stop`. */
  readonly delegate?: HookDelegate | null;
};

/** Whose delegate a turn is: its name, and the lead's session and turn that started it. */
export type HookDelegate = {
  readonly name: string;
  readonly parentSessionId: string;
  readonly parentTurnId: string | null;
};

/**
 * What a caller that knows the session tells a run of its hooks: whom the payloads are about, and the events that happened
 * before the loop began (the session was created), fired once the turn's sink exists so their invocations are on its record.
 */
export type HookRunScope = {
  readonly sessionId: string | null;
  readonly tenant: string;
  /** Set when the session is a delegate's: the turn's exit is guarded by `subagent_stop`, not `stop`. */
  readonly delegate?: HookDelegate | null;
  readonly events?: readonly { readonly event: HookEventName | string; readonly fields: HookFields }[];
};

/** When a payload is about one loop event, the instant and the number of that event. */
export type HookStamp = { readonly at: Date; readonly seq: number };

/**
 * `TurnHooks`: what the code of one turn calls to fire a hook event. It owns the turn's context (`session_id`, `tenant`,
 * `turn_id`), builds the payload through the event's schema, and hands it to the dispatcher with the turn's recorder, so a
 * node writes `step.hooks.emit(HookEvent.PostCompact, fields)` or `await step.hooks.gate(HookEvent.PreToolUse, fields)` and
 * nothing else. A payload that does not fit its schema is a bug of the caller: it is logged and the event is skipped (an
 * observe) or deferred (a gate); it never fails the turn.
 */
export class TurnHooks {
  /** A turn with no hooks: every call does nothing, so a node never tests for them. */
  static readonly none: TurnHooks = new TurnHooks({
    dispatcher: null,
    context: { sessionId: null, tenant: "default", turnId: null },
    now: () => new Date(0),
  });

  private readonly dispatcher: HookDispatcher | null;

  private readonly context: HookContext;

  private readonly now: () => Date;

  private readonly seq: () => number | null;

  private readonly record: HookRecorder | null;

  private readonly settleMs: number;

  /** The delegate this turn is, when it is one. */
  readonly delegate: HookDelegate | null;

  constructor(options: TurnHooksOptions) {
    this.dispatcher = options.dispatcher;
    this.context = options.context;
    this.now = options.now;
    this.seq = options.seq ?? (() => null);
    this.record = options.record ?? null;
    this.settleMs = options.settleMs ?? HOOK_SETTLE_MS;
    this.delegate = options.delegate ?? null;
  }

  /** The session this turn belongs to; `null` for a bare agent. */
  get sessionId(): string | null {
    return this.context.sessionId;
  }

  /** Whether any hook is registered: a caller with something costly to build checks first. */
  get active(): boolean {
    return this.dispatcher !== null && this.dispatcher.size > 0;
  }

  /** The ids of the gate hooks registered for `event`, in the order they run: who a verdict may be owed to. */
  gateIds(event: HookEventName | string): readonly string[] {
    return this.dispatcher === null ? [] : this.dispatcher.hooks(event).filter((spec) => spec.kind === HookKind.Gate).map((spec) => spec.id);
  }

  /** Fire an observe event. Returns at once. */
  emit(event: HookEventName | string, fields: HookFields, stamp?: HookStamp): void {
    const payload = this.payloadOf(event, fields, stamp);
    if (payload !== null && this.dispatcher !== null) {
      this.dispatcher.emit(payload.event, payload, { record: this.record });
    }
  }

  /** Ask the gates of an event. A `defer` verdict when nothing is registered, the event is reserved or the payload is wrong. */
  async gate(event: HookEventName | string, fields: HookFields, stamp?: HookStamp): Promise<HookVerdict> {
    const payload = this.payloadOf(event, fields, stamp);
    if (payload === null || this.dispatcher === null) {
      return NO_VERDICT;
    }
    return await this.dispatcher.gate(payload.event, payload, { record: this.record });
  }

  /** The turn is over: wait a little for the deliveries still queued, then forget its counts. */
  async settle(): Promise<void> {
    if (this.dispatcher === null) {
      return;
    }
    await this.dispatcher.idle(this.context.turnId, this.settleMs);
    this.dispatcher.endTurn(this.context.turnId);
  }

  private payloadOf(event: HookEventName | string, fields: HookFields, stamp?: HookStamp): HookPayload | null {
    if (this.dispatcher === null || !this.active) {
      return null;
    }
    const name = requireHookEvent(event);
    const descriptor = HOOK_EVENTS[name];
    if (descriptor.status === HookStatus.Reserved) {
      return null;
    }
    const parsed = descriptor.schema.safeParse({
      event: name,
      session_id: this.context.sessionId,
      tenant: this.context.tenant,
      turn_id: this.context.turnId,
      at: (stamp?.at ?? this.now()).toISOString(),
      seq: stamp?.seq ?? this.seq(),
      ...fields,
    });
    if (!parsed.success) {
      console.warn(`the payload of hook event ${name} does not fit its schema: ${parsed.error.message}`);
      return null;
    }
    return parsed.data as HookPayload;
  }
}
