
import type { AiAgentRun } from "@agent-harness/agent/Authoring";
import { type AiCaller, type AiCallerKind } from "@agent-harness/core/Authoring";
import { type SessionRequest, SessionRequestDisposition, requestInterrupts } from "../records/Request";

export interface ISessionRun {
  readonly signal: AbortSignal;
  attach(agentRun: AiAgentRun): void;
  cancel(reason?: string): boolean;
  steer(request: SessionRequest): boolean;
}

const RunPhase = { Idle: "idle", Iterating: "iterating", Finished: "finished" } as const;
type RunPhase = (typeof RunPhase)[keyof typeof RunPhase];

export class SessionRun<T> implements ISessionRun, PromiseLike<T>, AsyncIterable<unknown> {
  private readonly drive: (run: SessionRun<T>) => AsyncIterable<unknown>;
  private agentRun: AiAgentRun | null = null;
  private readonly controller = new AbortController();
  readonly signal = this.controller.signal;
  private cancelReason: string | null = null;
  private steers: SessionRequest[] = [];
  private phase: RunPhase = RunPhase.Idle;
  private output: T | undefined;

  constructor(drive: (run: SessionRun<T>) => AsyncIterable<unknown>) {
    this.drive = drive;
  }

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

  cancel(reason = "canceled"): boolean {
    if (this.phase === RunPhase.Finished) {
      return false;
    }
    this.controller.abort(reason);
    if (this.agentRun !== null) {
      return this.agentRun.cancel(reason);
    }
    this.cancelReason = reason;
    return true;
  }

  steer(request: SessionRequest): boolean {
    if (this.phase === RunPhase.Finished) {
      return false;
    }
    if (this.agentRun === null) {
      this.steers.push(request);
      return true;
    }
    const by: AiCaller = { id: request.authorId, name: null, kind: request.authorKind as AiCallerKind };
    if (request.disposition === SessionRequestDisposition.Redirect) {
      return this.agentRun.redirect(request.content, request.reason ?? "the request changed", { by, ref: request.id });
    }
    return this.agentRun.inject(request.content, { by, ref: request.id, interrupt: requestInterrupts(request) });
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
