/**
 * `SessionRun`: a streaming operation's result, `AiAgentRun`'s shape one level up.
 *
 *     const output = await generate(env, input);              // the output, once the turn has ended
 *     for await (const item of generate(env, input)) { ... } // every `AiAgentEvent` in order, then the output, last
 *     const run = generate(env, input); run.cancel("stop");  // the model stops; the turn ends `canceled`
 *
 * It runs once, when first awaited or iterated: nothing is touched before then, so building one is free and a caller that
 * drops it has done nothing. Awaiting it again, after it ran, returns the same output.
 */

import type { AiAgentRun } from "@agent-harness/agent/Run";
import { type AiCaller, type AiCallerKind } from "@agent-harness/core/Caller";
import { type SessionRequest, SessionRequestDisposition } from "../records/Request";

/** What a turn's runner needs of its `SessionRun`, whatever the output type: the run is handed to the loop through this. */
export interface ISessionRun {
  attach(agentRun: AiAgentRun): void;
  cancel(reason?: string): boolean;
  steer(request: SessionRequest): boolean;
}

const RunPhase = { Idle: "idle", Iterating: "iterating", Finished: "finished" } as const;
type RunPhase = (typeof RunPhase)[keyof typeof RunPhase];

export class SessionRun<T> implements ISessionRun, PromiseLike<T>, AsyncIterable<unknown> {
  private readonly drive: (run: SessionRun<T>) => AsyncIterable<unknown>;
  private agentRun: AiAgentRun | null = null;
  private cancelReason: string | null = null;
  // steers taken up before the loop's run existed
  private steers: SessionRequest[] = [];
  // one phase, not two flags: idle until iterated, iterating until the generator ends, then finished with its output
  private phase: RunPhase = RunPhase.Idle;
  private output: T | undefined;

  /** `drive` is an async generator that yields the loop's events and, last, the output `T`. */
  constructor(drive: (run: SessionRun<T>) => AsyncIterable<unknown>) {
    this.drive = drive;
  }

  /** The loop's run for this turn, so `cancel` can stop it. A cancel asked before it existed is applied now. */
  attach(agentRun: AiAgentRun): void {
    this.agentRun = agentRun;
    if (this.cancelReason !== null) {
      agentRun.cancel(this.cancelReason);
    }
    const waiting = this.steers;
    this.steers = [];
    for (const request of waiting) {
      this.steer(request);
    }
  }

  /**
   * Stop the turn: a model call in flight is canceled and the turn ends `canceled` at the next gate. `false` when the turn
   * already ended.
   */
  cancel(reason = "canceled"): boolean {
    if (this.phase === RunPhase.Finished) {
      return false;
    }
    if (this.agentRun !== null) {
      return this.agentRun.cancel(reason);
    }
    // applied the moment the loop's run exists
    this.cancelReason = reason;
    return true;
  }

  /**
   * Hand a steer request to the loop (`inject` or `redirect`), to be applied at its next boundary, with the request's id as
   * its reference so the journal can say which request became which message. `false` when the turn already ended: the
   * request stays queued, and is the next turn's message.
   */
  steer(request: SessionRequest): boolean {
    if (this.phase === RunPhase.Finished) {
      return false;
    }
    if (this.agentRun === null) {
      // applied the moment the loop's run exists
      this.steers.push(request);
      return true;
    }
    const by: AiCaller = { id: request.authorId, name: null, kind: request.authorKind as AiCallerKind };
    if (request.disposition === SessionRequestDisposition.Redirect) {
      return this.agentRun.redirect(request.content, request.reason ?? "the request changed", { by, ref: request.id });
    }
    return this.agentRun.inject(request.content, { by, ref: request.id });
  }

  [Symbol.asyncIterator](): AsyncIterator<unknown> {
    return this.iterate();
  }

  // eslint-disable-next-line unicorn/no-thenable
  then<R1 = T, R2 = never>(
    onfulfilled?: ((value: T) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> {
    return this.wait().then(onfulfilled, onrejected);
  }

  private async *iterate(): AsyncGenerator<unknown, void, undefined> {
    if (this.phase !== RunPhase.Idle) {
      if (this.phase === RunPhase.Finished) {
        yield this.output;
        return;
      }
      throw new Error("a session run is iterated or awaited once");
    }
    this.phase = RunPhase.Iterating;
    let last: unknown = null;
    for await (const item of this.drive(this)) {
      last = item;
      yield item;
    }
    this.output = last as T;
    this.phase = RunPhase.Finished;
  }

  private async wait(): Promise<T> {
    if (this.phase === RunPhase.Finished) {
      return this.output as T;
    }
    for await (const item of this.iterate()) {
      void item;
    }
    return this.output as T;
  }
}
