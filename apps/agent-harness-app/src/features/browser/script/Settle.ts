/**
 * Settle: wait until the page has stopped changing after an action, bounded by a total cap. Quiet means all of: no DOM mutation for `quietMs`,
 * no in-flight fetch / XMLHttpRequest and no running animation for `networkQuietMs`. The cap ends the wait with `settled: false`.
 *
 * Phases (`nextSettle`, pure; terminal phases absorb later ticks):
 *   watching --tick (quiet windows elapsed)--> quiet
 *   watching --tick (cap elapsed, not quiet)--> capped
 *   watching --tick (activity)--> watching (the activity clocks restart)
 *   watching --cancelled--> capped
 *
 * Fetch and XHR are wrapped once per document through primordials captured at load (a page that later replaces `fetch` is not counted, which only
 * makes the wait shorter, never wrong). The clock and the scheduler are injected so tests are deterministic.
 *
 * Exports: `SETTLE_LIMITS`, `SettlePhase`, `SettleEvent`, `SettleState`, `SettleResult`, `nextSettle`, `SettleSources`, `SettleEnv`, `trackNetwork`, `createSources`, `settle`.
 */
import { now as realNow } from "./Primordials";

export const SETTLE_LIMITS = { quietMs: 300, networkQuietMs: 500, capMs: 3000, pollMs: 50 } as const;

export const SettlePhase = { Watching: "watching", Quiet: "quiet", Capped: "capped" } as const;
export type SettleState =
  | { readonly phase: typeof SettlePhase.Watching; readonly startedAt: number; readonly lastMutationAt: number; readonly lastBusyAt: number }
  | { readonly phase: typeof SettlePhase.Quiet | typeof SettlePhase.Capped; readonly startedAt: number; readonly endedAt: number };
export type SettleEvent =
  | { readonly kind: "tick"; readonly at: number; readonly mutated: boolean; readonly inflight: number; readonly animations: number }
  | { readonly kind: "cancelled"; readonly at: number };
export type SettleResult = { readonly settled: boolean; readonly waitedMs: number };
export interface SettleOptions { readonly quietMs?: number; readonly networkQuietMs?: number; readonly capMs?: number }

export function startSettle(at: number): SettleState {
  return { phase: SettlePhase.Watching, startedAt: at, lastMutationAt: at, lastBusyAt: at };
}

export function nextSettle(state: SettleState, event: SettleEvent, options: SettleOptions = {}): SettleState {
  if (state.phase !== SettlePhase.Watching) return state;
  const quietMs = options.quietMs ?? SETTLE_LIMITS.quietMs;
  const networkQuietMs = options.networkQuietMs ?? SETTLE_LIMITS.networkQuietMs;
  const capMs = options.capMs ?? SETTLE_LIMITS.capMs;
  if (event.kind === "cancelled") return { phase: SettlePhase.Capped, startedAt: state.startedAt, endedAt: event.at };
  const lastMutationAt = event.mutated ? event.at : state.lastMutationAt;
  const lastBusyAt = event.inflight > 0 || event.animations > 0 ? event.at : state.lastBusyAt;
  if (event.at - lastMutationAt >= quietMs && event.at - lastBusyAt >= networkQuietMs) return { phase: SettlePhase.Quiet, startedAt: state.startedAt, endedAt: event.at };
  if (event.at - state.startedAt >= capMs) return { phase: SettlePhase.Capped, startedAt: state.startedAt, endedAt: event.at };
  return { phase: SettlePhase.Watching, startedAt: state.startedAt, lastMutationAt, lastBusyAt };
}

/** What the page is doing right now. `mutated()` answers true once per mutation burst (it resets on read). */
export interface SettleSources {
  mutated(): boolean;
  inflight(): number;
  animations(): number;
  dispose(): void;
}
export interface SettleEnv {
  now(): number;
  sleep(ms: number): Promise<void>;
  cancelled?(): boolean;
}

const COUNTER_KEY = Symbol.for("agent-harness.browser-driver.inflight");
interface Counter { count: number }

/** Wraps `fetch` and `XMLHttpRequest.send` of the window once; returns the shared counter. */
export function trackNetwork(win: Window = window): Counter {
  const holder = win as unknown as Record<symbol, Counter | undefined>;
  const known = holder[COUNTER_KEY];
  if (known !== undefined) return known;
  const counter: Counter = { count: 0 };
  Object.defineProperty(win, COUNTER_KEY, { value: counter, enumerable: false, configurable: false, writable: false });
  const apply = Reflect.apply;
  const scope = win as unknown as { fetch?: (...args: unknown[]) => Promise<unknown>; XMLHttpRequest?: { prototype: { send: (...args: unknown[]) => unknown; addEventListener: (...args: unknown[]) => void } } };
  const originalFetch = scope.fetch;
  if (typeof originalFetch === "function") {
    const done = (): void => {
      counter.count = Math.max(0, counter.count - 1);
    };
    scope.fetch = function (this: unknown, ...args: unknown[]): Promise<unknown> {
      counter.count += 1;
      let pending: Promise<unknown>;
      try {
        pending = apply(originalFetch, this ?? win, args) as Promise<unknown>;
      } catch (error) {
        done();
        throw error;
      }
      pending.then(done, done);
      return pending;
    };
  }
  const xhr = scope.XMLHttpRequest?.prototype;
  const originalSend = xhr?.send;
  const originalListen = xhr?.addEventListener;
  if (xhr !== undefined && typeof originalSend === "function" && typeof originalListen === "function") {
    xhr.send = function (this: unknown, ...args: unknown[]): unknown {
      counter.count += 1;
      let finished = false;
      const done = (): void => {
        if (finished) return;
        finished = true;
        counter.count = Math.max(0, counter.count - 1);
      };
      apply(originalListen, this, ["loadend", done]);
      try {
        return apply(originalSend, this, args);
      } catch (error) {
        done();
        throw error;
      }
    };
  }
  return counter;
}

/** Sources backed by a MutationObserver on the document, the network counter and `document.getAnimations()`. */
export function createSources(win: Window = window): SettleSources {
  const counter = trackNetwork(win);
  let dirty = false;
  const observer = new (win as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver(() => {
    dirty = true;
  });
  observer.observe(win.document, { subtree: true, childList: true, attributes: true, characterData: true });
  return {
    mutated() {
      const was = dirty;
      dirty = false;
      return was;
    },
    inflight: () => counter.count,
    animations() {
      const list = (win.document as { getAnimations?: () => { playState: string }[] }).getAnimations?.() ?? [];
      return list.filter((animation) => animation.playState === "running").length;
    },
    dispose: () => observer.disconnect(),
  };
}

const realSleep = ((setTimer) => (ms: number): Promise<void> => new Promise((resolve) => setTimer(resolve, ms)))(globalThis.setTimeout);
export const REAL_ENV: SettleEnv = { now: realNow, sleep: realSleep };

export async function settle(options: SettleOptions = {}, env: SettleEnv = REAL_ENV, sources?: SettleSources): Promise<SettleResult> {
  const own = sources ?? createSources();
  let state = startSettle(env.now());
  try {
    while (state.phase === SettlePhase.Watching) {
      await env.sleep(SETTLE_LIMITS.pollMs);
      const at = env.now();
      state = nextSettle(state, env.cancelled?.() === true ? { kind: "cancelled", at } : { kind: "tick", at, mutated: own.mutated(), inflight: own.inflight(), animations: own.animations() }, options);
    }
  } finally {
    if (sources === undefined) own.dispose();
  }
  return { settled: state.phase === SettlePhase.Quiet, waitedMs: state.endedAt - state.startedAt };
}
