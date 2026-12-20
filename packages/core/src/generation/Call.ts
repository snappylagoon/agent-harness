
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

export const CANCEL_GRACE_MS = 5000;

export type Hook<T> = (value: T) => void | Promise<void>;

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

export type AiCallStarted = {
  readonly address: string;
  readonly providerId: string;
  readonly wireId: string;
  readonly kind: string;
  readonly stream: boolean;
  readonly request: ChatRequest | null;
  readonly at: Date;
  readonly messageId: string;
  readonly caller: AiCaller | null;
};

export type AiCallRetrying = {
  readonly attempt: number;
  readonly delay: number;
  readonly error: AiCallError;
};

const retrying = new AsyncLocalStorage<(notice: AiCallRetrying) => Promise<void>>();

export async function announceRetry(notice: AiCallRetrying): Promise<void> {
  const notify = retrying.getStore();
  if (notify !== undefined) {
    await notify(notice);
  }
}

export function retryNotifier(): ((notice: AiCallRetrying) => Promise<void>) | undefined {
  return retrying.getStore();
}

export type AiCallRun = (
  started: (notice: AiCallStarted) => Promise<void>,
  signal: AbortSignal,
) => AsyncGenerator<AiStreamEvent>;

type Step =
  | { readonly outcome: "event"; readonly result: IteratorResult<AiStreamEvent> }
  | { readonly outcome: "threw"; readonly error: unknown };

const STOPPED = Symbol("stopped");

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
  private cancelRequested = false;
  private cancelReason: string | null = null;
  private readonly controller = new AbortController();
  private readonly stop = deferred<typeof STOPPED>();
  private readonly assembler = new StreamAssembler();
  private waiters: (() => void)[] = [];
  private driven = false;

  constructor(private readonly run: AiCallRun) {}


  onStarted(hook: Hook<AiCallStarted>): this {
    return this.add(this.startedHooks, hook);
  }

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


  get result(): AiCallResult | null {
    return this.outcome;
  }

  get canceled(): boolean {
    return this.wasCanceled;
  }

  get done(): boolean {
    return this.outcome !== null;
  }


  then<R1 = AiCallResult, R2 = never>(
    onfulfilled?: ((value: AiCallResult) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): PromiseLike<R1 | R2> {
    return this.drain().then(onfulfilled, onrejected);
  }

  async wait(): Promise<AiCallResult> {
    return this.drain();
  }

  private async drain(): Promise<AiCallResult> {
    while (this.outcome === null && this.driven) {
      await new Promise<void>((wake) => {
        this.waiters.push(wake);
      });
    }
    if (this.outcome === null) {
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
      throw new Error("an AiCall ended without its terminal value");
    }
    return this.outcome;
  }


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


  cancel(reason?: string | null): boolean {
    if (this.done || this.cancelRequested) {
      return false;
    }
    this.cancelReason = reason ?? null;
    this.cancelRequested = true;
    this.stop.resolve(STOPPED);
    return true;
  }

  async aclose(): Promise<void> {
    if (this.events !== null) {
      await this.events.return(undefined);
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.aclose();
  }


  private async *drive(): AsyncGenerator<AiStreamEvent> {
    if (this.done) {
      throw new Error("an AiCall runs once; await it again for its value");
    }
    const events = this.run((notice) => this.fire(this.startedHooks, notice), this.controller.signal);
    let pending: Promise<Step> | null = null;
    try {
      while (true) {
        if (this.cancelRequested) {
          const canceled = await this.endCanceled(events, pending);
          pending = null;
          yield canceled;
          return;
        }
        const step: Promise<Step> = this.step(events);
        pending = step;
        const winner = await Promise.race([step, this.stop.promise]);
        if (winner === STOPPED) {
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
        this.assembler.add(event);
        await this.fire(this.deltaHooks, event);
        yield event;
      }
    } finally {
      if (this.outcome === null) {
        await this.endCanceled(events, pending);
      } else {
        await closeQuietly(events, pending);
      }
      this.wake();
    }
  }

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

  private eventOf(finished: Step): AiStreamEvent {
    if (finished.outcome === "threw") {
      log.exception("an AiCall's binding threw", finished.error);
      const error = finished.error;
      return broken("binding_raised", `${error instanceof Error ? error.name : "Error"}: ${String(error instanceof Error ? error.message : error)}`);
    }
    if (finished.result.done) {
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

  private async endCanceled(events: AsyncGenerator<AiStreamEvent>, pending: Promise<Step> | null): Promise<AiCallError> {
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

function broken(code: string, message: string): AiCallError {
  return aiCallError({ kind: AiCallErrorKind.Transport, code, message, retryable: false });
}

export async function acloseQuietly(events: AsyncIterator<unknown>): Promise<void> {
  if (typeof events.return === "function") {
    await events.return(undefined);
  }
}

