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


export const HookKind = { Observe: "observe", Gate: "gate" } as const;
export type HookKind = (typeof HookKind)[keyof typeof HookKind];

export type HookOptions = {
  readonly id?: string;
  readonly matcher?: HookMatcher | null;
  readonly timeoutMs?: number;
  readonly failure?: HookFailure;
};

export const HookFailure = { Closed: "closed", Open: "open" } as const;
export type HookFailure = (typeof HookFailure)[keyof typeof HookFailure];

export type HookCall = {
  readonly hookId: string;
  readonly event: HookEventName;
  readonly signal: AbortSignal;
};

export type HookHandler = (payload: HookPayload, call: HookCall) => HookDecision | void | Promise<HookDecision | void>;

export type HookMatcher = string | readonly string[];

export type HookInput = {
  readonly id: string;
  readonly event: HookEventName | string;
  readonly matcher?: HookMatcher | null;
  readonly handler: HookHandler;
  readonly timeoutMs?: number;
  readonly failure?: HookFailure;
  readonly kind?: HookKind;
};

const MINTED = new WeakSet<object>();

export function builtinHook(input: HookInput): HookInput {
  const minted = Object.freeze({ ...input });
  MINTED.add(minted);
  return minted;
}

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
  maxQueue: 100,
  maxInvocationsPerTurn: 200,
  maxPluginInvocationsPerTurn: 50,
  pluginBreakerThreshold: 5,
  pluginTimeoutMs: 2000,
  pluginMaxTimeoutMs: 5000,
  maxPluginReruns: 3,
  maxContinues: 3,
} as const;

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

export type HookRecorder = (record: HookRecord) => void | Promise<void>;

export type HookScope = {
  readonly record?: HookRecorder | null;
  readonly signal?: AbortSignal | null;
};

export type PluginHookStatus = { readonly invocations: number; readonly consecutiveFailures: number; readonly disabled: boolean };

export type HookVerdict = {
  readonly decision: HookDecisionKind;
  readonly reason: string | null;
  readonly blockedBy: string | null;
  readonly modifiedInput: Readonly<Record<string, unknown>> | string | undefined;
  readonly modifiedOutput: unknown;
  readonly additionalContext: string | null;
  readonly continue: boolean;
  readonly continueCapped: boolean;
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
  readonly overflow: number;
  readonly capped: number;
  readonly suppressed: number;
};

export type HookDispatcherOptions = {
  readonly recorder?: HookRecorder | null;
  readonly maxQueue?: number;
  readonly maxInvocationsPerTurn?: number;
  readonly maxContinues?: number;
  readonly maxPluginInvocationsPerTurn?: number;
  readonly pluginBreakerThreshold?: number;
  readonly parent?: HookDispatcher | null;
};

type QueuedItem = { readonly payload: HookPayload; readonly scope: HookScope; readonly caller: HookDispatcher; readonly turn: string };

type Entry = {
  readonly spec: HookSpec;
  readonly queue: QueuedItem[];
  draining: boolean;
  readonly plugin: string | null;
  readonly owner: HookDispatcher;
};

type PluginState = { invocations: number; consecutiveFailures: number; disabled: boolean; readonly turns: Map<string, number> };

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
  | { readonly ok: false; readonly error: string; readonly timedOut: boolean; readonly ms: number; readonly budget?: true };

export class HookDispatcher {
  private readonly entries: Entry[] = [];

  private parent: HookDispatcher | null;

  private readonly recorder: HookRecorder | null;

  private readonly maxQueue: number;

  private readonly maxInvocations: number;

  private readonly maxContinues: number;

  private readonly maxPluginInvocations: number;

  private readonly breakerThreshold: number;

  private readonly plugins = new Map<string, PluginState>();

  private readonly cancelled = new Set<string>();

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
    this.maxPluginInvocations = options.maxPluginInvocationsPerTurn ?? HOOK_DEFAULTS.maxPluginInvocationsPerTurn;
    this.breakerThreshold = options.pluginBreakerThreshold ?? HOOK_DEFAULTS.pluginBreakerThreshold;
  }

  inherit(parent: HookDispatcher | null): void {
    if (parent === this) {
      throw new Error("a dispatcher cannot inherit from itself");
    }
    this.parent = parent;
  }

  register(input: HookInput): HookSpec {
    return this.add(input, null);
  }

  registerPlugin(plugin: string, input: HookInput): HookSpec {
    if (plugin === "" || plugin.includes(":")) {
      throw new Error(`${JSON.stringify(plugin)} is not a plugin name a hook may carry`);
    }
    const prefix = `plugin:${plugin}:`;
    if (!input.id.startsWith(prefix) || input.id.length === prefix.length) {
      throw new Error(`the id of a hook of plugin ${plugin} starts with ${JSON.stringify(prefix)} (got ${JSON.stringify(input.id)})`);
    }
    if (MINTED.has(input)) {
      throw new Error(`a plugin cannot register a built-in hook (${JSON.stringify(input.id)})`);
    }
    const kind = input.kind ?? HookKind.Observe;
    const timeoutMs = Math.max(1, Math.min(input.timeoutMs ?? HOOK_DEFAULTS.pluginTimeoutMs, HOOK_DEFAULTS.pluginMaxTimeoutMs));
    const failure = kind === HookKind.Gate ? HookFailure.Closed : (input.failure ?? HookFailure.Open);
    const spec = this.add({ ...input, kind, timeoutMs, failure }, plugin);
    if (!this.plugins.has(plugin)) {
      this.plugins.set(plugin, { invocations: 0, consecutiveFailures: 0, disabled: false, turns: new Map() });
    }
    return spec;
  }

  unregisterPlugin(plugin: string): number {
    const before = this.entries.length;
    for (let at = this.entries.length - 1; at >= 0; at -= 1) {
      if (this.entries[at]?.plugin === plugin) {
        this.entries.splice(at, 1);
      }
    }
    this.plugins.delete(plugin);
    return before - this.entries.length;
  }

  pluginStatus(plugin: string): PluginHookStatus {
    const state = this.stateOf(plugin);
    return state === null
      ? { invocations: 0, consecutiveFailures: 0, disabled: false }
      : { invocations: state.invocations, consecutiveFailures: state.consecutiveFailures, disabled: state.disabled };
  }

  enablePlugin(plugin: string): boolean {
    const state = this.stateOf(plugin);
    if (state === null) {
      return false;
    }
    state.disabled = false;
    state.consecutiveFailures = 0;
    return true;
  }

  cancelTurn(turnId: string | null): void {
    this.cancelled.add(turnId ?? NO_TURN);
  }

  private stateOf(plugin: string): PluginState | null {
    return this.plugins.get(plugin) ?? this.parent?.stateOf(plugin) ?? null;
  }

  private isCancelled(turn: string, scope: HookScope): boolean {
    return scope.signal?.aborted === true || this.cancelled.has(turn) || (this.parent?.isCancelled(turn, scope) ?? false);
  }

  private isLive(entry: Entry): boolean {
    return this.collect().includes(entry);
  }

  private add(input: HookInput, plugin: string | null): HookSpec {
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
      failure: input.failure ?? (kind === HookKind.Gate ? HookFailure.Closed : HookFailure.Open),
      kind,
      builtin: plugin === null && MINTED.has(input),
    };
    const entry: Entry = { spec, queue: [], draining: false, plugin, owner: this };
    const builtins = this.entries.filter((one) => one.spec.builtin).length;
    if (spec.builtin) {
      this.entries.splice(builtins, 0, entry);
    } else if (plugin !== null) {
      this.entries.splice(builtins + this.entries.filter((one) => one.plugin !== null).length, 0, entry);
    } else {
      this.entries.push(entry);
    }
    return spec;
  }

  unregister(id: string): boolean {
    const at = this.entries.findIndex((entry) => entry.spec.id === id);
    if (at < 0) {
      return false;
    }
    this.entries.splice(at, 1);
    return true;
  }

  hooks(event?: HookEventName | string): readonly HookSpec[] {
    const name = event === undefined ? null : requireHookEvent(event);
    return this.collect().filter((entry) => name === null || entry.spec.event === name).map((entry) => entry.spec);
  }

  get size(): number {
    return this.entries.length + (this.parent === null ? 0 : this.parent.size);
  }

  stats(): HookStats {
    return { ...this.counts };
  }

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

  endTurn(turnId: string | null): void {
    const turn = turnId ?? NO_TURN;
    this.cancelled.delete(turn);
    for (const state of this.plugins.values()) {
      state.turns.delete(turn);
    }
    this.parent?.endTurn(turnId);
    this.byTurn.delete(turn);
    for (const key of [...this.continues.keys()]) {
      if (key.startsWith(`${turn}\u0000`)) {
        this.continues.delete(key);
      }
    }
  }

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
    let reruns = 0;

    const finish = (): HookVerdict => {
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
    };

    const apply = async (entry: Entry): Promise<HookVerdict | null> => {
      const spec = entry.spec;
      const plugin = entry.plugin;
      if (!matches(spec, descriptor.matcherField, payload)) {
        return null;
      }
      if (plugin !== null && entry.owner.isDisabled(entry)) {
        const reason = `plugin ${plugin} gate disabled by the circuit breaker: re-enable the plugin`;
        await this.recordCompleted(scope, spec, HookDecisionKind.Block, 0);
        if (!reasons.has(HookDecisionKind.Block)) {
          reasons.set(HookDecisionKind.Block, reason);
        }
        best = HookDecisionKind.Block;
        blockedBy = spec.id;
        return finish();
      }
      ran += 1;
      const outcome = await this.invoke(entry, payload, scope, turn);
      if (plugin !== null && (!this.isLive(entry) || this.isCancelled(turn, scope))) {
        return null;
      }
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
        const closed = plugin !== null || spec.failure === HookFailure.Closed;
        if (!(!outcome.ok && outcome.budget === true)) {
          entry.owner.noteResult(entry, false);
        }
        await this.recordFailure(scope, spec, failure, !outcome.ok && outcome.timedOut, closed, outcome.ms);
        if (closed) {
          const who = plugin === null ? `hook ${spec.id}` : `plugin ${plugin} hook ${spec.id}`;
          return { ...NO_VERDICT, decision: HookDecisionKind.Block, reason: `${who} failed closed: ${failure}`, blockedBy: spec.id, ran };
        }
        return null;
      }
      entry.owner.noteResult(entry, true);
      await this.recordCompleted(scope, spec, decision === null ? HookDecisionKind.Defer : (decision.decision ?? HookDecisionKind.Allow), outcome.ms);
      if (decision === null) {
        return null;
      }
      const kind = decision.decision ?? HookDecisionKind.Allow;
      const effective = plugin !== null && kind === HookDecisionKind.Allow ? HookDecisionKind.Defer : kind;
      if (plugin === null) {
        if (decision.reason !== undefined && !reasons.has(kind)) {
          reasons.set(kind, decision.reason);
        }
      } else if ((effective === HookDecisionKind.Ask || effective === HookDecisionKind.Block) && !reasons.has(effective)) {
        reasons.set(effective, `plugin ${plugin}: ${decision.reason ?? (effective === HookDecisionKind.Block ? "blocked" : "asks for approval")}`);
      }
      if (RANK[effective] > RANK[best]) {
        best = effective;
      }
      if (effective === HookDecisionKind.Block) {
        blockedBy = spec.id;
        return finish();
      }
      if (decision.additional_context !== undefined) {
        contexts.push(decision.additional_context);
      }
      const mayChange = plugin === null || reruns < HOOK_DEFAULTS.maxPluginReruns;
      let changed = false;
      if (mayChange && decision.modified_input !== undefined && modifies.input !== null) {
        modifiedInput = decision.modified_input;
        payload = { ...payload, [modifies.input]: decision.modified_input };
        changed = true;
      }
      if (mayChange && decision.modified_output !== undefined && modifies.output !== null) {
        modifiedOutput = decision.modified_output;
        payload = { ...payload, [modifies.output]: decision.modified_output };
        changed = true;
      }
      if (decision.continue === true && CONTINUING.has(name)) {
        keepGoing = true;
        continueReason ??= decision.reason ?? null;
      }
      if (plugin !== null && changed) {
        reruns += 1;
        for (const guard of gates) {
          if (guard.spec.builtin) {
            const early = await apply(guard);
            if (early !== null) {
              return early;
            }
          }
        }
      }
      return null;
    };

    for (const entry of gates) {
      const early = await apply(entry);
      if (early !== null) {
        return early;
      }
    }
    return finish();
  }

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


  private queueObservers(name: HookEventName, payload: HookPayload, scope: HookScope): void {
    const descriptor = HOOK_EVENTS[name];
    const turn = turnOf(payload);
    for (const entry of this.collect()) {
      if (entry.spec.kind !== HookKind.Observe || entry.spec.event !== name || !matches(entry.spec, descriptor.matcherField, payload) || entry.owner.isDisabled(entry)) {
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
        queueMicrotask(() => void this.drain(entry));
      }
    }
  }

  private async drain(entry: Entry): Promise<void> {
    try {
      for (let item = entry.queue.shift(); item !== undefined; item = entry.queue.shift()) {
        try {
          await item.caller.deliver(entry, item);
        } finally {
          item.caller.settled(item.turn);
        }
      }
    } finally {
      entry.draining = false;
    }
  }

  private async deliver(entry: Entry, item: QueuedItem): Promise<void> {
    const spec = entry.spec;
    if (entry.owner.isDisabled(entry)) {
      return;
    }
    const outcome = await this.invoke(entry, item.payload, item.scope, item.turn);
    if (entry.plugin !== null && !this.isLive(entry)) {
      return;
    }
    if (outcome.ok) {
      entry.owner.noteResult(entry, true);
      await this.recordCompleted(item.scope, spec, null, outcome.ms);
    } else if (outcome.budget !== true) {
      entry.owner.noteResult(entry, false);
      await this.recordFailure(item.scope, spec, outcome.error, outcome.timedOut, false, outcome.ms);
    }
  }

  private isDisabled(entry: Entry): boolean {
    return entry.plugin !== null && this.plugins.get(entry.plugin)?.disabled === true;
  }

  private noteResult(entry: Entry, ok: boolean): void {
    const state = entry.plugin === null ? undefined : this.plugins.get(entry.plugin);
    if (state === undefined) {
      return;
    }
    if (ok) {
      state.consecutiveFailures = 0;
    } else {
      state.consecutiveFailures += 1;
      if (state.consecutiveFailures >= this.breakerThreshold) {
        state.disabled = true;
      }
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


  private async invoke(entry: Entry, payload: HookPayload, scope: HookScope, turn: string): Promise<Outcome> {
    const spec = entry.spec;
    this.counts.invocations += 1;
    const used = (this.byTurn.get(turn) ?? 0) + (spec.builtin ? 0 : 1);
    if (this.byTurn.size >= TURN_MEMORY && !this.byTurn.has(turn)) {
      this.byTurn.clear();
    }
    this.byTurn.set(turn, used);
    const budget = entry.plugin === null ? undefined : entry.owner.plugins.get(entry.plugin);
    if (budget !== undefined) {
      budget.invocations += 1;
      const spent = (budget.turns.get(turn) ?? 0) + 1;
      budget.turns.set(turn, spent);
      if (spent > entry.owner.maxPluginInvocations) {
        this.counts.capped += 1;
        return { ok: false, error: `the plugin reached its budget of ${entry.owner.maxPluginInvocations} hook invocations in the turn`, timedOut: false, ms: 0, budget: true };
      }
    }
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

function matches(spec: HookSpec, field: string | null, payload: HookPayload): boolean {
  if (spec.matcher === null) {
    return true;
  }
  const value = field === null ? undefined : payload[field];
  return typeof value === "string" && spec.matcher.some((pattern) => pattern === value || fnmatchCase(value, pattern));
}

let made = 0;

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
