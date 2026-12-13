/**
 * `AiCall`: one model call, as a value the caller can await, iterate, observe and cancel.
 *
 * `AiClient.generate`, `AiClient.stream` and every `ai.<kind>()` return one, so the shapes callers already use keep
 * working: `await` it for the `AiTurn | AiCallError`, or `for await` over it for the deltas and then that same
 * value, last. On top of that it takes hooks, before it runs:
 *
 *     const answer = await ai.generate(request).onDelta(show).onEnded(done).onError(fail).onCanceled(stopped);
 *
 * and whoever holds it can stop it, streamed or not:
 *
 *     call.cancel("user pressed stop");    // the model stops; the call ends with a `canceled` AiCallError
 *
 * To stop several calls, cancel each: `for (const c of calls) c.cancel()`.
 *
 * The rules the hooks keep:
 *
 * - `started` fires once, when the request is sent: after the address resolved and the settings passed the checks. A
 *   refusal never reaches a provider, so it fires `error` without `started`.
 * - `retrying` fires before each wait between attempts of a binding that retries, with the attempt that failed and how
 *   long it will wait. It is not an ending: the call goes on.
 * - `delta` fires for each piece of a streamed call. A call made with `stream: false` has none.
 * - Exactly one of `ended`, `error` or `canceled` fires for a call that runs.
 * - `canceled` fires when the call is stopped before its terminal value, and receives the `canceled` `AiCallError`: the
 *   reason, and for a stream the text so far as `partial`. It fires after the binding has stopped (or after
 *   `CANCEL_GRACE_MS`, for a binding that ignores its signal), so "canceled" means the model stopped.
 * - There are two ways to stop a call, and both stop the model the same way:
 *   - `cancel(reason)`: awaiting returns the `canceled` value, and iterating yields it last. Nothing is thrown.
 *   - `await call.aclose()` (or `await using call = ...`): the same, for a call being iterated.
 * - Canceling before the call runs sends no request, and fires `canceled` without `started`. Canceling a call that has
 *   already ended does nothing.
 * - A hook that throws is logged and does not stop the call: a broken observer cannot break a model call.
 * - A binding that throws, which is a bug in it, is logged and ends the call as an `AiCallError` with code
 *   `binding_raised`, firing `error`: the one-ending rule holds even for a broken binding. So does one that stops
 *   without its terminal value (`binding_incomplete`) or yields something that is neither a delta nor a terminal value
 *   (`binding_unexpected`).
 * - A call has one consumer driving it. A second `await` while it runs waits for that consumer's ending and returns the
 *   same value; iterating a call someone else is driving is an error. Leaving a `for await` early with `break` does not
 *   stop the call: the consumer may await the rest, or `aclose()` it.
 * - Hooks attach before the call runs; a call runs once. Awaiting a finished call returns its value again; iterating
 *   one that already ran is an error.
 *
 * A call does nothing until it is awaited or iterated, like a coroutine.
 *
 * How cancel reaches the provider: the run is given an `AbortSignal` that `cancel` aborts, and a binding stops its
 * provider when it is aborted. Closing the binding's generator is not enough on its own, because a generator cannot be
 * closed while a step of it is still pending.
 */

import { AsyncLocalStorage } from "node:async_hooks";

import { deferred } from "../Async";
import type { AiCaller } from "../Caller";
import { AiCallErrorKind } from "../Errors";
import type { AiCallError } from "../Errors";
import type { ChatRequest } from "../converters/Converter";
import { aiCallError, isAiCallError, isAiTurn } from "./Result";
import type { AiCallResult, AiTurn } from "./Result";
import { StreamAssembler } from "./Streaming";
import type { AiDelta, AiStreamEvent } from "./Streaming";
import { AiErrorCode } from "../ErrorCodes";

/** How long a canceled call waits for its binding to unwind before it records the cancel anyway. */
export const CANCEL_GRACE_MS = 5000;

/** What a hook is: called with the value, possibly asynchronously; its failure is logged, never fatal. */
export type Hook<T> = (value: T) => void | Promise<void>;

/** A minimal logger, so a failing hook or a broken binding is seen without being fatal. */
export const log = {
  error(message: string, ...details: unknown[]): void {
    console.error(message, ...details);
  },
  exception(message: string, error: unknown): void {
    console.error(message, error);
  },
};

const DELTA_KINDS: ReadonlySet<string> = new Set([
  "text",
  "reasoning",
  "tool_use_start",
  "tool_use_input",
  "content_stop",
  "message_stop",
  "usage",
  "unrecognised",
]);

/**
 * What `started` receives: where the request went, what was sent, and the id the answer's message will carry, so a
 * stream's deltas can be tied to that message before it exists. `caller` is whom the call is for
 * (the `caller` option of the call): what a usage recorder attributes it to.
 */
export type AiCallStarted = {
  readonly address: string;
  readonly providerId: string;
  readonly wireId: string;
  readonly kind: string;
  readonly stream: boolean;
  /** What was sent, as the chat shape: `model` is the provider's wire id. `null` for an embedding, image, audio or video call. */
  readonly request: ChatRequest | null;
  readonly at: Date;
  readonly messageId: string;
  readonly caller: AiCaller | null;
};

/**
 * What `retrying` receives: an attempt failed with a retryable error and the binding will wait `delay` seconds and try
 * again. `attempt` counts from 1 and is the one that failed.
 */
export type AiCallRetrying = {
  readonly attempt: number;
  readonly delay: number;
  readonly error: AiCallError;
};

// The call being driven, for the bindings' retry loops: a binding has no handle on its `AiCall`, so the driver leaves its
// notifier here, and `announceRetry` finds it. Each step of a call runs inside it, so it holds the notifier of exactly
// that call.
const retrying = new AsyncLocalStorage<(notice: AiCallRetrying) => Promise<void>>();

/**
 * For a binding, before it waits to retry: the call being driven fires `retrying`. Does nothing outside a call, and
 * never throws: a hook's failure is logged.
 */
export async function announceRetry(notice: AiCallRetrying): Promise<void> {
  const notify = retrying.getStore();
  if (notify !== undefined) {
    await notify(notice);
  }
}

/** The notifier of the call being driven, for a wrapper that forwards its inner call's retries; `undefined` outside a call. */
export function retryNotifier(): ((notice: AiCallRetrying) => Promise<void>) | undefined {
  return retrying.getStore();
}

/**
 * What a call runs: given the `started` notifier and the signal `cancel` aborts, the events of one call, ending with its
 * terminal value.
 */
export type AiCallRun = (
  started: (notice: AiCallStarted) => Promise<void>,
  signal: AbortSignal,
) => AsyncGenerator<AiStreamEvent>;

type Step =
  | { readonly outcome: "event"; readonly result: IteratorResult<AiStreamEvent> }
  | { readonly outcome: "threw"; readonly error: unknown };

const STOPPED = Symbol("stopped");

/** One model call. Built by `AiClient`; a caller never constructs one. */
export class AiCall implements PromiseLike<AiCallResult>, AsyncIterable<AiStreamEvent> {
  private readonly startedHooks: Hook<AiCallStarted>[] = [];
  private readonly retryHooks: Hook<AiCallRetrying>[] = [];
  private readonly deltaHooks: Hook<AiDelta>[] = [];
  private readonly endedHooks: Hook<AiTurn>[] = [];
  private readonly errorHooks: Hook<AiCallError>[] = [];
  private readonly canceledHooks: Hook<AiCallError>[] = [];
  private events: AsyncGenerator<AiStreamEvent> | null = null;
  private outcome: AiCallResult | null = null;
  private wasCanceled = false;
  // The stop signal: `cancelRequested` is set at once; `stopped` resolves so `drive` can race its steps against it.
  private cancelRequested = false;
  private cancelReason: string | null = null;
  private readonly controller = new AbortController();
  private readonly stop = deferred<typeof STOPPED>();
  // The deltas so far, for a canceled call's `partial`.
  private readonly assembler = new StreamAssembler();
  // Awaiters of another consumer's ending, woken when the outcome is recorded or the consumer lets go.
  private waiters: (() => void)[] = [];
  // A consumer is reading the call, from its first step until it ends or lets go.
  private driven = false;

  constructor(private readonly run: AiCallRun) {}

  // ── hooks ──────────────────────────────────────────────────────────────────

  onStarted(hook: Hook<AiCallStarted>): this {
    return this.add(this.startedHooks, hook);
  }

  /**
   * Fires before each wait between attempts, so a caller sees a model that is struggling, not only one that finally
   * failed. Not an ending: the call goes on.
   */
  onRetry(hook: Hook<AiCallRetrying>): this {
    return this.add(this.retryHooks, hook);
  }

  onDelta(hook: Hook<AiDelta>): this {
    return this.add(this.deltaHooks, hook);
  }

  onEnded(hook: Hook<AiTurn>): this {
    return this.add(this.endedHooks, hook);
  }

  onError(hook: Hook<AiCallError>): this {
    return this.add(this.errorHooks, hook);
  }

  onCanceled(hook: Hook<AiCallError>): this {
    return this.add(this.canceledHooks, hook);
  }

  // ── what the call is now ───────────────────────────────────────────────────

  /** The terminal value, once there is one. */
  get result(): AiCallResult | null {
    return this.outcome;
  }

  get canceled(): boolean {
    return this.wasCanceled;
  }

  get done(): boolean {
    return this.outcome !== null;
  }

  // ── await ──────────────────────────────────────────────────────────────────

  /** `await call`: the terminal value. */
  then<R1 = AiCallResult, R2 = never>(
    onfulfilled?: ((value: AiCallResult) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return this.drain().then(onfulfilled, onrejected);
  }

  /** `await call`, as a promise, for `Promise.all` and the like. */
  async wait(): Promise<AiCallResult> {
    return this.drain();
  }

  private async drain(): Promise<AiCallResult> {
    // Another consumer is driving it: wait for its ending, or take over when it lets go.
    while (this.outcome === null && this.driven) {
      await new Promise<void>((wake) => {
        this.waiters.push(wake);
      });
    }
    if (this.outcome === null) {
      // Claimed before any await: a second awaiter now waits for this one.
      this.driven = true;
      try {
        for await (const event of this.iterator()) {
          void event;
        }
      } finally {
        this.release();
      }
    }
    if (this.outcome === null) {
      // Unreachable: every way `drive` ends records a value.
      throw new Error("an AiCall ended without its terminal value");
    }
    return this.outcome;
  }

  // ── iterate ────────────────────────────────────────────────────────────────

  [Symbol.asyncIterator](): AsyncIterator<AiStreamEvent> {
    if (this.done) {
      throw new Error("an AiCall runs once; await it again for its value");
    }
    if (this.driven) {
      throw new Error("an AiCall has one consumer at a time; await it to share its value");
    }
    this.driven = true;
    return this.iterator();
  }

  /**
   * The events, as an iterator that lets go of the call when the consumer leaves early: `break` ends the loop, not the
   * call, so the consumer may await the rest. `aclose()` is what stops it.
   */
  private iterator(): AsyncGenerator<AiStreamEvent> & { [Symbol.asyncDispose](): Promise<void> } {
    if (this.events === null) {
      this.events = this.drive();
    }
    const events = this.events;
    const release = (): void => this.release();
    const view = {
      next: async (): Promise<IteratorResult<AiStreamEvent>> => {
        const step = await events.next();
        if (step.done) {
          release();
        }
        return step;
      },
      return: async (): Promise<IteratorResult<AiStreamEvent>> => {
        release();
        return { done: true, value: undefined };
      },
      throw: async (error: unknown): Promise<IteratorResult<AiStreamEvent>> => {
        release();
        throw error;
      },
      [Symbol.asyncIterator]: (): AsyncGenerator<AiStreamEvent> => view as unknown as AsyncGenerator<AiStreamEvent>,
      [Symbol.asyncDispose]: async (): Promise<void> => this.aclose(),
    };
    return view as unknown as AsyncGenerator<AiStreamEvent> & { [Symbol.asyncDispose](): Promise<void> };
  }

  private release(): void {
    this.driven = false;
    this.wake();
  }

  private wake(): void {
    const waiting = this.waiters;
    this.waiters = [];
    for (const wake of waiting) {
      wake();
    }
  }

  // ── cancel ─────────────────────────────────────────────────────────────────

  /**
   * Stop the call: the binding is stopped, and the call ends with a `canceled` `AiCallError`. False when the call had
   * already ended or was already canceled.
   *
   * True means the signal was raised, not that the call ends canceled: a terminal value that lands in the same turn of
   * the loop wins, and the call ends `ended` or `error`. Read `call.canceled` or the result's kind for what happened.
   */
  cancel(reason?: string | null): boolean {
    if (this.done || this.cancelRequested) {
      return false;
    }
    this.cancelReason = reason ?? null;
    this.cancelRequested = true;
    this.stop.resolve(STOPPED);
    return true;
  }

  /**
   * Stop the call the iterator's way: the binding is stopped and `canceled` fires, unless the call had already ended or
   * never started running.
   */
  async aclose(): Promise<void> {
    if (this.events !== null) {
      await this.events.return(undefined);
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.aclose();
  }

  // ── the run ────────────────────────────────────────────────────────────────

  private async *drive(): AsyncGenerator<AiStreamEvent> {
    if (this.done) {
      throw new Error("an AiCall runs once; await it again for its value");
    }
    const events = this.run((notice) => this.fire(this.startedHooks, notice), this.controller.signal);
    let pending: Promise<Step> | null = null;
    try {
      while (true) {
        // Before the first step, nothing is sent.
        if (this.cancelRequested) {
          const canceled = await this.endCanceled(events, pending);
          pending = null;
          yield canceled;
          return;
        }
        // Each step of the binding races the stop signal, so `cancel()` stops a call that is waiting on its model,
        // streamed or not.
        const step: Promise<Step> = this.step(events);
        pending = step;
        const winner = await Promise.race([step, this.stop.promise]);
        if (winner === STOPPED) {
          // The signal won: the loop's next turn ends the call.
          continue;
        }
        pending = null;
        const event = this.eventOf(winner);
        if (isAiTurn(event) || isAiCallError(event)) {
          this.outcome = event;
          this.wake();
          if (isAiTurn(event)) {
            await this.fire(this.endedHooks, event);
          } else {
            await this.fire(this.errorHooks, event);
          }
          yield event;
          return;
        }
        // A spent assembler still holds what arrived, for `partial`.
        this.assembler.add(event);
        await this.fire(this.deltaHooks, event);
        yield event;
      }
    } finally {
      // Stopped the iterator's way (`aclose()`): record it, then let the generator unwind.
      if (this.outcome === null) {
        await this.endCanceled(events, pending);
      } else {
        await closeQuietly(events, pending);
      }
      this.wake();
    }
  }

  /** One step of the binding, run where `announceRetry` can find this call. It never rejects: a throw is a value. */
  private step(events: AsyncGenerator<AiStreamEvent>): Promise<Step> {
    return retrying.run(
      (notice) => this.fire(this.retryHooks, notice),
      async (): Promise<Step> => {
        try {
          return { outcome: "event", result: await events.next() };
        } catch (error) {
          return { outcome: "threw", error };
        }
      },
    );
  }

  /** The event a finished step stands for: the binding's own, or the terminal error a broken binding becomes. */
  private eventOf(finished: Step): AiStreamEvent {
    if (finished.outcome === "threw") {
      // A binding that threw: still one terminal value, one hook.
      log.exception("an AiCall's binding threw", finished.error);
      const error = finished.error;
      return broken("binding_raised", `${error instanceof Error ? error.name : "Error"}: ${String(error instanceof Error ? error.message : error)}`);
    }
    if (finished.result.done) {
      // A binding that ended without its terminal value.
      log.error("an AiCall's binding ended without its terminal value");
      return broken("binding_incomplete", "the binding's stream ended without its terminal value");
    }
    const event: unknown = finished.result.value;
    if (isAiTurn(event) || isAiCallError(event)) {
      return event;
    }
    const kind = typeof event === "object" && event !== null ? (event as { kind?: unknown }).kind : undefined;
    if (typeof kind === "string" && DELTA_KINDS.has(kind)) {
      return event as AiDelta;
    }
    log.error("an AiCall's binding yielded something that is no stream event", event);
    return broken("binding_unexpected", `the binding yielded a ${describe(event)}`);
  }

  /** Stop the binding, then record the `canceled` value and fire `canceled`, in that order. */
  private async endCanceled(events: AsyncGenerator<AiStreamEvent>, pending: Promise<Step> | null): Promise<AiCallError> {
    // The provider's stream, and any retry backoff, end here.
    this.controller.abort();
    await closeQuietly(events, pending);
    const canceled = aiCallError({
      kind: AiCallErrorKind.Canceled,
      code: AiErrorCode.Canceled,
      message: this.cancelReason ?? "the call was canceled",
      retryable: false,
      partial: this.assembler.partial(),
    });
    this.outcome = canceled;
    this.wasCanceled = true;
    this.wake();
    await this.fire(this.canceledHooks, canceled);
    return canceled;
  }

  private add<T>(hooks: Hook<T>[], hook: Hook<T>): this {
    if (this.events !== null) {
      throw new Error("attach hooks before the call runs");
    }
    hooks.push(hook);
    return this;
  }

  private async fire<T>(hooks: readonly Hook<T>[], value: T): Promise<void> {
    for (const hook of hooks) {
      try {
        await hook(value);
      } catch (error) {
        log.exception("an AiCall hook threw; the call goes on", error);
      }
    }
  }
}

/**
 * Wait for a binding step still in flight to unwind (so its `finally` blocks, which close the provider's connection or
 * stream, have run), then close the binding's generator. Bounded by `CANCEL_GRACE_MS`: a binding that ignores its
 * signal cannot hold a cancel forever.
 */
async function closeQuietly(events: AsyncGenerator<AiStreamEvent>, pending: Promise<Step> | null): Promise<void> {
  let settled = true;
  if (pending !== null) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const grace = new Promise<"late">((done) => {
      timer = setTimeout(() => done("late"), CANCEL_GRACE_MS);
      timer.unref?.();
    });
    settled = (await Promise.race([pending, grace])) !== "late";
    clearTimeout(timer);
  }
  const closing = events.return(undefined).catch((error: unknown) => {
    log.exception("an AiCall's binding failed to close", error);
  });
  if (settled) {
    await closing;
  }
}

function describe(value: unknown): string {
  if (value === null) {
    return "null";
  }
  return typeof value === "object" ? (value.constructor?.name ?? "object") : typeof value;
}

/** The terminal value for a binding that broke its contract: a bug, so never retried. */
function broken(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Transport, code, message, retryable: false });
}

/** Close a stream if it can be closed: a binding's `stream` is an async generator in practice, but the protocol only promises an iterator. */
export async function acloseQuietly(events: AsyncIterator<unknown>): Promise<void> {
  if (typeof events.return === "function") {
    await events.return(undefined);
  }
}

