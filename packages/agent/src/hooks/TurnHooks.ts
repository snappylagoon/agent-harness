import { HookStatus } from "./Descriptor";
import type { HookFields } from "./Descriptor";
import { HookDispatcher, HookKind, NO_VERDICT } from "./Dispatcher";
import type { HookRecorder, HookVerdict } from "./Dispatcher";
import { HOOK_EVENTS } from "./events/index";
import { requireHookEvent } from "./Names";
import type { HookEventName } from "./Names";
import type { HookContext, HookPayload } from "./Payload";

export const HOOK_SETTLE_MS = 250;

export type TurnHooksOptions = {
  readonly dispatcher: HookDispatcher | null;
  readonly context: HookContext;
  readonly now: () => Date;
  readonly seq?: () => number | null;
  readonly record?: HookRecorder | null;
  readonly settleMs?: number;
  readonly subagent?: HookSubagent | null;
  /** @deprecated Use subagent. */
  readonly delegate?: HookSubagent | null;
  readonly deferTurnEndNotification?: boolean;
};

export type HookSubagent = {
  readonly name: string;
  readonly parentSessionId: string;
  readonly parentTurnId: string | null;
};

export type HookRunScope = {
  readonly sessionId: string | null;
  readonly tenant: string;
  readonly subagent?: HookSubagent | null;
  /** @deprecated Use subagent. */
  readonly delegate?: HookSubagent | null;
  readonly events?: readonly { readonly event: HookEventName | string; readonly fields: HookFields }[];
  readonly deferTurnEndNotification?: boolean;
};

export type HookStamp = { readonly at: Date; readonly seq: number };

export class TurnHooks {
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

  readonly subagent: HookSubagent | null;

  /** @deprecated Use subagent. */
  get delegate(): HookSubagent | null { return this.subagent; }

  readonly deferTurnEndNotification: boolean;

  constructor(options: TurnHooksOptions) {
    this.dispatcher = options.dispatcher;
    this.context = options.context;
    this.now = options.now;
    this.seq = options.seq ?? (() => null);
    this.record = options.record ?? null;
    this.settleMs = options.settleMs ?? HOOK_SETTLE_MS;
    this.subagent = options.subagent ?? options.delegate ?? null;
    this.deferTurnEndNotification = options.deferTurnEndNotification === true;
  }

  get sessionId(): string | null {
    return this.context.sessionId;
  }

  get active(): boolean {
    return this.dispatcher !== null && this.dispatcher.size > 0;
  }

  gateIds(event: HookEventName | string): readonly string[] {
    return this.dispatcher === null ? [] : this.dispatcher.hooks(event).filter((spec) => spec.kind === HookKind.Gate).map((spec) => spec.id);
  }

  emit(event: HookEventName | string, fields: HookFields, stamp?: HookStamp): void {
    const payload = this.payloadOf(event, fields, stamp);
    if (payload !== null && this.dispatcher !== null) {
      this.dispatcher.emit(payload.event, payload, { record: this.record });
    }
  }

  async gate(event: HookEventName | string, fields: HookFields, stamp?: HookStamp): Promise<HookVerdict> {
    const payload = this.payloadOf(event, fields, stamp);
    if (payload === null || this.dispatcher === null) {
      return NO_VERDICT;
    }
    return await this.dispatcher.gate(payload.event, payload, { record: this.record });
  }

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

/** @deprecated Use HookSubagent. */
export type HookDelegate = HookSubagent;
