import { AsyncLocalStorage } from "node:async_hooks";

import { AiAgentEventKind } from "../events/Kinds";
import { fnmatchCase } from "../tools/Fnmatch";
import { HookDecisionKind, HookDecisionSchema } from "./Decision";
import type { HookDecision } from "./Decision";
import { HookCapability } from "./Descriptor";
import { HOOK_EVENTS } from "./events/index";
import { HookEvent, requireHookEvent } from "./Names";
import type { HookEventName } from "./Names";
import type { HookPayload } from "./Payload";

/**
 * `HookDispatcher`: where hooks are registered and where the harness asks them.
 *
 * Two ways to ask. `emit(event, payload)` is for **observe**: every matching observe hook gets the payload through a bounded
 * queue of its own, fire-and-forget under its timeout, and the caller never waits and never sees an error (a hook that
 * throws, times out or overflows its queue is counted and recorded). `gate(event, payload)` is for a **decision point**: the
 * gate hooks run in registration order and the answer is combined (`HookVerdict`): the first `block` wins, modifications chain
 * (each hook sees the one before), `block` over `ask` over `allow` otherwise, and a hook that fails or times out follows its
 * failure policy (`closed` blocks with a reason, `open` lets it through). A gate also queues the observe hooks of its event.
 *
 * Every invocation is recorded through a `HookRecorder` (`hook.started`, then `hook.completed` or `hook.failed`), the agent's
 * own event sink for a turn. Caps: a turn invokes at most `maxInvocationsPerTurn` hooks, and `stop` and `subagent_stop` may
 * keep the turn going at most `maxContinues` times in a row. A hook's own work does not fire hooks: while a handler runs,
 * `emit` and `gate` do nothing (`stats().suppressed` counts them).
 *
 * A dispatcher may have a `parent`: its hooks run after the parent's, so an agent's own hooks stand beside the host's shared
 * ones. The caps and the queues are the caller's.
 */

export const HookKind = { Observe: "observe", Gate: "gate" } as const;
export type HookKind = (typeof HookKind)[keyof typeof HookKind];

/** What an agent's `onHook` and `gate` take beside the handler. `id` is made when left out. */
export type HookOptions = {
  readonly id?: string;
  readonly matcher?: HookMatcher | null;
  readonly timeoutMs?: number;
  readonly failure?: HookFailure;
};

/** What a hook does when it fails or times out: `closed` blocks (a gate) and `open` lets it through. */
export const HookFailure = { Closed: "closed", Open: "open" } as const;
export type HookFailure = (typeof HookFailure)[keyof typeof HookFailure];

/** What a handler is told besides the payload. `signal` aborts at the timeout, for a handler that can stop its work. */
export type HookCall = {
  readonly hookId: string;
  readonly event: HookEventName;
  readonly signal: AbortSignal;
};

export type HookHandler = (payload: HookPayload, call: HookCall) => HookDecision | void | Promise<HookDecision | void>;

/** An exact name, a glob (`mcp_*`) or a list of them, matched against the event's `matcherField`. */
export type HookMatcher = string | readonly string[];

/** A hook as `register` takes it: `timeoutMs`, `failure` and `kind` have defaults. `event` may be a PascalCase alias. */
export type HookInput = {
  readonly id: string;
  readonly event: HookEventName | string;
  readonly matcher?: HookMatcher | null;
  readonly handler: HookHandler;
  readonly timeoutMs?: number;
  readonly failure?: HookFailure;
  readonly kind?: HookKind;
  /** A hook the host always runs (a guard it owns): it does not count against `maxInvocationsPerTurn`, which bounds the hooks a person added. */
  readonly builtin?: boolean;
};

/** A registered hook, defaults filled in. */
export type HookSpec = {
  readonly id: string;
  readonly event: HookEventName;
  readonly matcher: readonly string[] | null;
  readonly handler: HookHandler;
  readonly timeoutMs: number;
  readonly failure: HookFailure;
  readonly kind: HookKind;
  readonly builtin: boolean;
};

export const HOOK_DEFAULTS = {
  timeoutMs: 5000,
  /** Observe deliveries a hook may have waiting; a further one is dropped and counted. */
  maxQueue: 100,
  maxInvocationsPerTurn: 200,
  /** Consecutive times `stop` or `subagent_stop` may keep a turn going. */
  maxContinues: 3,
} as const;

/** The three lines of an invocation, as the `hook.*` events carry them. */
export type HookRecord =
  | { readonly kind: typeof AiAgentEventKind.HookStarted; readonly hookId: string; readonly event: HookEventName; readonly hookKind: HookKind }
  | {
      readonly kind: typeof AiAgentEventKind.HookCompleted;
      readonly hookId: string;
      readonly event: HookEventName;
      readonly hookKind: HookKind;
      readonly decision: HookDecisionKind | null;
      readonly elapsedMs: number;
    }
  | {
      readonly kind: typeof AiAgentEventKind.HookFailed;
      readonly hookId: string;
      readonly event: HookEventName;
      readonly hookKind: HookKind;
      readonly error: string;
      readonly timedOut: boolean;
      readonly blocked: boolean;
      readonly elapsedMs: number;
    };

/** Where invocations are recorded. It may be async; a failure of it is the recorder's own and never reaches a hook or a caller. */
export type HookRecorder = (record: HookRecord) => void | Promise<void>;

/** Per call: where this call's invocations are recorded (a turn's event sink), instead of the dispatcher's own recorder. */
export type HookScope = { readonly record?: HookRecorder | null };

/** What a gate decided, all hooks combined. `decision` is `defer` when no hook had an opinion. */
export type HookVerdict = {
  readonly decision: HookDecisionKind;
  readonly reason: string | null;
  /** The hook whose `block` (or closed failure) ended it. */
  readonly blockedBy: string | null;
  /** The input after every hook's change; `undefined` when none changed it. */
  readonly modifiedInput: Readonly<Record<string, unknown>> | string | undefined;
  readonly modifiedOutput: unknown;
  readonly additionalContext: string | null;
  /** At `stop` and `subagent_stop`: do not stop, run another step with `reason`. */
  readonly continue: boolean;
  /** A hook asked to continue and the cap of consecutive continues was reached: the turn stops. */
  readonly continueCapped: boolean;
  /** How many hooks ran. */
  readonly ran: number;
};

export const NO_VERDICT: HookVerdict = Object.freeze({
  decision: HookDecisionKind.Defer,
  reason: null,
  blockedBy: null,
  modifiedInput: undefined,
  modifiedOutput: undefined,
  additionalContext: null,
  continue: false,
  continueCapped: false,
  ran: 0,
});

export type HookStats = {
  readonly invocations: number;
  readonly errors: number;
  readonly timeouts: number;
  /** Observe deliveries dropped because a hook's queue was full. */
  readonly overflow: number;
  /** Invocations refused by the per-turn cap. */
  readonly capped: number;
  /** Calls that came from inside a hook and were ignored. */
  readonly suppressed: number;
};

export type HookDispatcherOptions = {
  readonly recorder?: HookRecorder | null;
  readonly maxQueue?: number;
  readonly maxInvocationsPerTurn?: number;
  readonly maxContinues?: number;
  readonly parent?: HookDispatcher | null;
};

type QueuedItem = { readonly payload: HookPayload; readonly scope: HookScope; readonly caller: HookDispatcher; readonly turn: string };

type Entry = { readonly spec: HookSpec; readonly queue: QueuedItem[]; draining: boolean };

/** A handler's own work runs inside this, so what it does cannot fire hooks again. */
const inHook = new AsyncLocalStorage<true>();

const CONTINUING: ReadonlySet<HookEventName> = new Set([HookEvent.Stop, HookEvent.SubagentStop]);
const RANK: Readonly<Record<HookDecisionKind, number>> = {
  [HookDecisionKind.Defer]: 0,
  [HookDecisionKind.Allow]: 1,
  [HookDecisionKind.Ask]: 2,
  [HookDecisionKind.Block]: 3,
};
const NO_TURN = "-";
const TURN_MEMORY = 10_000;

type Outcome =
  | { readonly ok: true; readonly value: HookDecision | void; readonly ms: number }
  | { readonly ok: false; readonly error: string; readonly timedOut: boolean; readonly ms: number };

export class HookDispatcher {
  private readonly entries: Entry[] = [];

  private parent: HookDispatcher | null;

  private readonly recorder: HookRecorder | null;

  private readonly maxQueue: number;

  private readonly maxInvocations: number;

  private readonly maxContinues: number;

  private readonly counts = { invocations: 0, errors: 0, timeouts: 0, overflow: 0, capped: 0, suppressed: 0 };

  private readonly byTurn = new Map<string, number>();

  private readonly continues = new Map<string, number>();

  private readonly inflight = new Map<string, number>();

  private readonly waiters = new Map<string, (() => void)[]>();

  constructor(options: HookDispatcherOptions = {}) {
    this.parent = options.parent ?? null;
    this.recorder = options.recorder ?? null;
    this.maxQueue = options.maxQueue ?? HOOK_DEFAULTS.maxQueue;
    this.maxInvocations = options.maxInvocationsPerTurn ?? HOOK_DEFAULTS.maxInvocationsPerTurn;
    this.maxContinues = options.maxContinues ?? HOOK_DEFAULTS.maxContinues;
  }

  /** Run this dispatcher's hooks after `parent`'s (a shared dispatcher beside an agent's own); `null` stands alone. */
  inherit(parent: HookDispatcher | null): void {
    if (parent === this) {
      throw new Error("a dispatcher cannot inherit from itself");
    }
    this.parent = parent;
  }

  /** Add a hook. Refused: a second hook with the same id, an event that is not one, a matcher on an event with no matcher field, a gate on an observe event. */
  register(input: HookInput): HookSpec {
    const event = requireHookEvent(input.event);
    const descriptor = HOOK_EVENTS[event];
    if (this.entries.some((entry) => entry.spec.id === input.id)) {
      throw new Error(`a hook with the id ${JSON.stringify(input.id)} is registered already`);
    }
    const kind = input.kind ?? HookKind.Observe;
    if (kind === HookKind.Gate && descriptor.capability === HookCapability.Observe) {
      throw new Error(`${event} is an observe event: a hook there reacts and cannot decide`);
    }
    const matcher = input.matcher === undefined || input.matcher === null ? null : typeof input.matcher === "string" ? [input.matcher] : [...input.matcher];
    if (matcher !== null && (descriptor.matcherField === null || matcher.length === 0)) {
      throw new Error(
        descriptor.matcherField === null
          ? `${event} has no field to match: hook ${JSON.stringify(input.id)} cannot name a matcher`
          : `hook ${JSON.stringify(input.id)} has an empty matcher`,
      );
    }
    const spec: HookSpec = {
      id: input.id,
      event,
      matcher,
      handler: input.handler,
      timeoutMs: input.timeoutMs ?? HOOK_DEFAULTS.timeoutMs,
      // the guardrails fail closed; what only reacts fails open
      failure: input.failure ?? (kind === HookKind.Gate ? HookFailure.Closed : HookFailure.Open),
      kind,
      builtin: input.builtin === true,
    };
    const entry: Entry = { spec, queue: [], draining: false };
    if (spec.builtin) {
      // a guard the host owns runs before every hook a person added, so a person's hook sees what the guard left
      this.entries.splice(this.entries.filter((one) => one.spec.builtin).length, 0, entry);
    } else {
      this.entries.push(entry);
    }
    return spec;
  }

  /** Remove a hook by id; `false` when this dispatcher has none (a parent's is the parent's to remove). */
  unregister(id: string): boolean {
    const at = this.entries.findIndex((entry) => entry.spec.id === id);
    if (at < 0) {
      return false;
    }
    this.entries.splice(at, 1);
    return true;
  }

  /** The hooks, the parent's first: all of them, or only those of `event`. */
  hooks(event?: HookEventName | string): readonly HookSpec[] {
    const name = event === undefined ? null : requireHookEvent(event);
    return this.collect().filter((entry) => name === null || entry.spec.event === name).map((entry) => entry.spec);
  }

  /** How many hooks are registered here and above: zero means a caller may skip building a payload. */
  get size(): number {
    return this.entries.length + (this.parent === null ? 0 : this.parent.size);
  }

  stats(): HookStats {
    return { ...this.counts };
  }

  /**
   * Deliver `payload` to the observe hooks of `event`. Returns at once: nothing here waits for a hook, and nothing here
   * throws.
   */
  emit(event: HookEventName | string, payload: HookPayload, scope: HookScope = {}): void {
    try {
      if (inHook.getStore() === true) {
        this.counts.suppressed += 1;
        return;
      }
      this.queueObservers(requireHookEvent(event), payload, scope);
    } catch (error) {
      this.counts.errors += 1;
      console.warn(`hook emit of ${String(event)} failed`, error);
    }
  }

  /**
   * Ask the gate hooks of `event` and combine what they decide. The observe hooks of the event are queued too, with the
   * payload as it came. Never throws: a dispatcher fault is a `defer`.
   */
  async gate(event: HookEventName | string, payload: HookPayload, scope: HookScope = {}): Promise<HookVerdict> {
    try {
      if (inHook.getStore() === true) {
        this.counts.suppressed += 1;
        return NO_VERDICT;
      }
      const name = requireHookEvent(event);
      this.queueObservers(name, payload, scope);
      return await this.runGates(name, payload, scope);
    } catch (error) {
      this.counts.errors += 1;
      console.warn(`hook gate of ${String(event)} failed`, error);
      return NO_VERDICT;
    }
  }

  /** Forget the counts of a turn that ended (its invocations, its consecutive continues). */
  endTurn(turnId: string | null): void {
    const turn = turnId ?? NO_TURN;
    this.byTurn.delete(turn);
    for (const key of [...this.continues.keys()]) {
      if (key.startsWith(`${turn}\u0000`)) {
        this.continues.delete(key);
      }
    }
  }

  /** Resolve once the observe deliveries queued for `turnId` have run, or after `timeoutMs`: `true` when they all did. */
  async idle(turnId: string | null, timeoutMs: number): Promise<boolean> {
    const turn = turnId ?? NO_TURN;
    if ((this.inflight.get(turn) ?? 0) === 0) {
      return true;
    }
    return await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => resolve(false), timeoutMs);
      const waiting = this.waiters.get(turn) ?? [];
      waiting.push(() => {
        clearTimeout(timer);
        resolve(true);
      });
      this.waiters.set(turn, waiting);
    });
  }

  // ── gates ───────────────────────────────────────────────────────────────────

  private async runGates(name: HookEventName, original: HookPayload, scope: HookScope): Promise<HookVerdict> {
    const descriptor = HOOK_EVENTS[name];
    const gates = this.collect().filter((entry) => entry.spec.kind === HookKind.Gate && entry.spec.event === name);
    if (gates.length === 0) {
      return NO_VERDICT;
    }
    const modifies = descriptor.capability === HookCapability.GateModify ? descriptor.modifies : { input: null, output: null };
    const turn = turnOf(original);
    let payload: HookPayload = original;
    let best: HookDecisionKind = HookDecisionKind.Defer;
    const reasons = new Map<HookDecisionKind, string>();
    const contexts: string[] = [];
    let blockedBy: string | null = null;
    let modifiedInput: HookVerdict["modifiedInput"];
    let modifiedOutput: unknown;
    let keepGoing = false;
    let continueReason: string | null = null;
    let ran = 0;
    for (const entry of gates) {
      if (!matches(entry.spec, descriptor.matcherField, payload)) {
        continue;
      }
      ran += 1;
      const outcome = await this.invoke(entry.spec, payload, scope, turn);
      let decision: HookDecision | null = null;
      let failure: string | null = outcome.ok ? null : outcome.error;
      if (outcome.ok && outcome.value !== undefined) {
        const parsed = HookDecisionSchema.safeParse(outcome.value);
        if (parsed.success) {
          decision = parsed.data;
        } else {
          failure = `the hook answered with something that is not a decision: ${parsed.error.message}`;
        }
      }
      if (failure !== null) {
        const closed = entry.spec.failure === HookFailure.Closed;
        await this.recordFailure(scope, entry.spec, failure, !outcome.ok && outcome.timedOut, closed, outcome.ms);
        if (closed) {
          return { ...NO_VERDICT, decision: HookDecisionKind.Block, reason: `hook ${entry.spec.id} failed closed: ${failure}`, blockedBy: entry.spec.id, ran };
        }
        continue;
      }
      await this.recordCompleted(scope, entry.spec, decision === null ? HookDecisionKind.Defer : (decision.decision ?? HookDecisionKind.Allow), outcome.ms);
      if (decision === null) {
        continue;
      }
      const kind = decision.decision ?? HookDecisionKind.Allow;
      if (decision.reason !== undefined && !reasons.has(kind)) {
        reasons.set(kind, decision.reason);
      }
      if (RANK[kind] > RANK[best]) {
        best = kind;
      }
      if (kind === HookDecisionKind.Block) {
        blockedBy = entry.spec.id;
        break;
      }
      if (decision.additional_context !== undefined) {
        contexts.push(decision.additional_context);
      }
      if (decision.modified_input !== undefined && modifies.input !== null) {
        modifiedInput = decision.modified_input;
        payload = { ...payload, [modifies.input]: decision.modified_input };
      }
      if (decision.modified_output !== undefined && modifies.output !== null) {
        modifiedOutput = decision.modified_output;
        payload = { ...payload, [modifies.output]: decision.modified_output };
      }
      if (decision.continue === true && CONTINUING.has(name)) {
        keepGoing = true;
        continueReason ??= decision.reason ?? null;
      }
    }
    const blocked = best === HookDecisionKind.Block;
    const [goOn, capped] = blocked ? [false, false] : this.judgeContinue(name, turn, keepGoing);
    return {
      decision: best,
      reason: capped ? `the turn was kept going ${this.maxContinues} times in a row: it stops` : (reasons.get(best) ?? (goOn ? continueReason : null)),
      blockedBy,
      modifiedInput,
      modifiedOutput,
      additionalContext: contexts.length > 0 ? contexts.join("\n\n") : null,
      continue: goOn,
      continueCapped: capped,
      ran,
    };
  }

  /** Whether the turn is kept going, and whether the cap of consecutive continues stopped it. */
  private judgeContinue(name: HookEventName, turn: string, asked: boolean): [boolean, boolean] {
    if (!CONTINUING.has(name)) {
      return [false, false];
    }
    const key = `${turn}\u0000${name}`;
    if (!asked) {
      this.continues.delete(key);
      return [false, false];
    }
    const done = this.continues.get(key) ?? 0;
    if (done >= this.maxContinues) {
      this.continues.delete(key);
      return [false, true];
    }
    this.continues.set(key, done + 1);
    return [true, false];
  }

  // ── observe ─────────────────────────────────────────────────────────────────

  private queueObservers(name: HookEventName, payload: HookPayload, scope: HookScope): void {
    const descriptor = HOOK_EVENTS[name];
    const turn = turnOf(payload);
    for (const entry of this.collect()) {
      if (entry.spec.kind !== HookKind.Observe || entry.spec.event !== name || !matches(entry.spec, descriptor.matcherField, payload)) {
        continue;
      }
      if (entry.queue.length >= this.maxQueue) {
        this.counts.overflow += 1;
        continue;
      }
      entry.queue.push({ payload, scope, caller: this, turn });
      this.inflight.set(turn, (this.inflight.get(turn) ?? 0) + 1);
      if (!entry.draining) {
        entry.draining = true;
        // off the caller's stack: a hook never runs inside the call that fired it
        queueMicrotask(() => void this.drain(entry));
      }
    }
  }

  private async drain(entry: Entry): Promise<void> {
    try {
      for (let item = entry.queue.shift(); item !== undefined; item = entry.queue.shift()) {
        try {
          await item.caller.deliver(entry.spec, item);
        } finally {
          item.caller.settled(item.turn);
        }
      }
    } finally {
      entry.draining = false;
    }
  }

  private async deliver(spec: HookSpec, item: QueuedItem): Promise<void> {
    const outcome = await this.invoke(spec, item.payload, item.scope, item.turn);
    if (outcome.ok) {
      await this.recordCompleted(item.scope, spec, null, outcome.ms);
    } else {
      await this.recordFailure(item.scope, spec, outcome.error, outcome.timedOut, false, outcome.ms);
    }
  }

  private settled(turn: string): void {
    const left = (this.inflight.get(turn) ?? 1) - 1;
    if (left > 0) {
      this.inflight.set(turn, left);
      return;
    }
    this.inflight.delete(turn);
    for (const wake of this.waiters.get(turn) ?? []) {
      wake();
    }
    this.waiters.delete(turn);
  }

  // ── one invocation ──────────────────────────────────────────────────────────

  private async invoke(spec: HookSpec, payload: HookPayload, scope: HookScope, turn: string): Promise<Outcome> {
    this.counts.invocations += 1;
    const used = (this.byTurn.get(turn) ?? 0) + (spec.builtin ? 0 : 1);
    if (this.byTurn.size >= TURN_MEMORY && !this.byTurn.has(turn)) {
      this.byTurn.clear();
    }
    this.byTurn.set(turn, used);
    if (!spec.builtin && used > this.maxInvocations) {
      this.counts.capped += 1;
      return { ok: false, error: `the turn reached its cap of ${this.maxInvocations} hook invocations`, timedOut: false, ms: 0 };
    }
    await this.write(scope, { kind: AiAgentEventKind.HookStarted, hookId: spec.id, event: spec.event, hookKind: spec.kind });
    const began = performance.now();
    const control = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const work = new Promise<HookDecision | void>((resolve, reject) => {
        try {
          // the handler and everything it starts run inside the guard
          resolve(inHook.run(true, () => spec.handler(payload, { hookId: spec.id, event: spec.event, signal: control.signal })));
        } catch (error) {
          reject(error);
        }
      });
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          control.abort();
          reject(new HookTimeout(spec.timeoutMs));
        }, spec.timeoutMs);
      });
      // a handler that outlives its timeout has nobody left to hear it
      work.catch(() => undefined);
      const value = await Promise.race([work, late]);
      return { ok: true, value, ms: elapsed(began) };
    } catch (error) {
      this.counts.errors += 1;
      const timedOut = error instanceof HookTimeout;
      if (timedOut) {
        this.counts.timeouts += 1;
      }
      return { ok: false, error: error instanceof Error ? error.message : String(error), timedOut, ms: elapsed(began) };
    } finally {
      clearTimeout(timer);
    }
  }

  // ── recording ───────────────────────────────────────────────────────────────

  private async recordCompleted(scope: HookScope, spec: HookSpec, decision: HookDecisionKind | null, ms: number): Promise<void> {
    await this.write(scope, {
      kind: AiAgentEventKind.HookCompleted,
      hookId: spec.id,
      event: spec.event,
      hookKind: spec.kind,
      decision,
      elapsedMs: ms,
    });
  }

  private async recordFailure(scope: HookScope, spec: HookSpec, error: string, timedOut: boolean, blocked: boolean, ms: number): Promise<void> {
    await this.write(scope, {
      kind: AiAgentEventKind.HookFailed,
      hookId: spec.id,
      event: spec.event,
      hookKind: spec.kind,
      error,
      timedOut,
      blocked,
      elapsedMs: ms,
    });
  }

  private async write(scope: HookScope, record: HookRecord): Promise<void> {
    const record_ = scope.record ?? this.recorderOf();
    if (record_ === null) {
      return;
    }
    try {
      await record_(record);
    } catch (error) {
      console.warn(`a hook record (${record.kind}) could not be written`, error);
    }
  }

  private recorderOf(): HookRecorder | null {
    return this.recorder ?? (this.parent === null ? null : this.parent.recorderOf());
  }

  /** The hooks of this dispatcher and above, the parent's first. */
  private collect(): Entry[] {
    return [...(this.parent === null ? [] : this.parent.collect()), ...this.entries];
  }
}

class HookTimeout extends Error {
  constructor(ms: number) {
    super(`the hook did not answer within ${ms} ms`);
    this.name = "HookTimeout";
  }
}

function elapsed(began: number): number {
  return Math.max(0, Math.round(performance.now() - began));
}

function turnOf(payload: HookPayload): string {
  const turn = payload["turn_id"];
  return typeof turn === "string" ? turn : NO_TURN;
}

/** Whether `spec`'s matcher accepts the payload: no matcher takes everything, else the matcher field must equal or glob one entry. */
function matches(spec: HookSpec, field: string | null, payload: HookPayload): boolean {
  if (spec.matcher === null) {
    return true;
  }
  const value = field === null ? undefined : payload[field];
  return typeof value === "string" && spec.matcher.some((pattern) => pattern === value || fnmatchCase(value, pattern));
}

let made = 0;

/** The `HookInput` of `onHook` (an observer) or `gate` (a decider): what an agent and a run register through. */
export function hookInputOf(kind: HookKind, event: HookEventName | string, handler: HookHandler, options: HookOptions = {}): HookInput {
  made += 1;
  return {
    id: options.id ?? `hook_${made}`,
    event,
    handler,
    kind,
    ...(options.matcher === undefined ? {} : { matcher: options.matcher }),
    ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
    ...(options.failure === undefined ? {} : { failure: options.failure }),
  };
}
