
import type { AiCaller } from "@agent-harness/core/Authoring";
import { AiRole, aiMessageFromText, aiMessageWithCaller } from "@agent-harness/core/Authoring";
import type { AiMessage } from "@agent-harness/core/Authoring";
import { AiCancellation } from "./engine/Step";
import { AiSteering, aiSteer } from "./engine/Steering";
import type { AiEventSink } from "./events/Emitter";
import { hookInputOf, HookKind } from "./hooks/Dispatcher";
import type { HookHandler, HookInput, HookOptions } from "./hooks/Dispatcher";
import type { HookEventName } from "./hooks/Names";
import { AiAgentCommandName } from "./events/Kinds";
import type { AiAgentEvent } from "./events/Kinds";
import { AiSubscriptions } from "./events/Subscriptions";
import { AsyncQueue, AsyncQueueOverflow } from "./harness/Queue";
import type { AiAgentResponse } from "./Response";

export type AiRunDriver = (sinks: readonly AiEventSink[], hooks: readonly HookInput[]) => Promise<AiAgentResponse>;
export type AiSettle = (response: AiAgentResponse) => Promise<AiAgentResponse>;

const DONE = Symbol("done");

export class AiAgentRun
  extends AiSubscriptions<AiAgentRun>
  implements PromiseLike<AiAgentResponse>, AsyncIterable<AiAgentEvent | AiAgentResponse>
{
  private readonly turnId: string;

  private readonly steering: AiSteering;

  private readonly later: Record<string, AiSettle>;

  private readonly driver: AiRunDriver;

  private readonly cancellation: AiCancellation;

  private readonly handlers: AiEventSink[] = [];

  private readonly hookInputs: HookInput[] = [];

  private readonly queue = new AsyncQueue<AiAgentEvent | typeof DONE>({ name: "run_events", overflow: AsyncQueueOverflow.DropOldest });

  private task: Promise<AiAgentResponse> | null = null;

  private finished = false;

  constructor(
    turnId: string,
    drive: AiRunDriver,
    cancellation: AiCancellation,
    later: Record<string, AiSettle> = {},
    steering: AiSteering | null = null,
  ) {
    super();
    this.turnId = turnId;
    this.steering = steering ?? new AiSteering();
    this.later = later;
    this.driver = drive;
    this.cancellation = cancellation;
  }

  get id(): string {
    return this.turnId;
  }

  get done(): boolean {
    return this.task !== null && this.finished;
  }

  protected add(handler: AiEventSink, sink: AiEventSink): AiAgentRun {
    void handler;
    if (this.task !== null) {
      throw new Error("attach handlers before the run starts");
    }
    this.handlers.push(sink);
    return this;
  }

  onHook(event: HookEventName | string, handler: HookHandler, options: HookOptions = {}): AiAgentRun {
    return this.addHook(hookInputOf(HookKind.Observe, event, handler, options));
  }

  gate(event: HookEventName | string, handler: HookHandler, options: HookOptions = {}): AiAgentRun {
    return this.addHook(hookInputOf(HookKind.Gate, event, handler, options));
  }

  private addHook(input: HookInput): AiAgentRun {
    if (this.task !== null) {
      throw new Error("attach hooks before the run starts");
    }
    this.hookInputs.push(input);
    return this;
  }

  cancel(reason = "canceled"): boolean {
    if (this.done && !("settle" in this.later)) {
      return false;
    }
    return this.cancellation.cancel(reason);
  }

  inject(
    message: string | AiMessage,
    options: { by?: AiCaller | null; ref?: string | null; interrupt?: boolean } = {},
  ): boolean {
    return this.steer(AiAgentCommandName.Inject, message, null, options.by ?? null, options.ref ?? null, options.interrupt);
  }

  redirect(
    message: string | AiMessage,
    reason = "the request changed",
    options: { by?: AiCaller | null; ref?: string | null } = {},
  ): boolean {
    return this.steer(AiAgentCommandName.Redirect, message, reason, options.by ?? null, options.ref ?? null);
  }

  private steer(
    command: AiAgentCommandName,
    message: string | AiMessage,
    reason: string | null,
    by: AiCaller | null,
    ref: string | null,
    interrupt?: boolean,
  ): boolean {
    if (this.done) {
      return false;
    }
    let said = typeof message === "string" ? aiMessageFromText(AiRole.USER, message) : message;
    if (said.role !== AiRole.USER) {
      throw new Error("a steer is a user message");
    }
    if (said.caller === null && by !== null) {
      said = aiMessageWithCaller(said, by);
    }
    return this.steering.submit(
      aiSteer(command, said, {
        reason,
        by: by !== null ? by.id : null,
        ref,
        ...(interrupt === undefined ? {} : { interrupt }),
      }),
    );
  }

  async settled(): Promise<AiAgentResponse> {
    const response = await this;
    const settle = this.later.settle;
    return settle !== undefined ? await settle(response) : response;
  }

  // eslint-disable-next-line unicorn/no-thenable
  then<R1 = AiAgentResponse, R2 = never>(
    onfulfilled?: ((value: AiAgentResponse) => R1 | PromiseLike<R1>) | null,
    onrejected?: ((reason: unknown) => R2 | PromiseLike<R2>) | null,
  ): Promise<R1 | R2> {
    return this.started().then(onfulfilled, onrejected);
  }

  [Symbol.asyncIterator](): AsyncIterator<AiAgentEvent | AiAgentResponse> {
    return this.iterate();
  }

  private async *iterate(): AsyncGenerator<AiAgentEvent | AiAgentResponse, void, undefined> {
    if (this.task !== null) {
      yield await this.task;
      return;
    }
    const task = this.started(true);
    while (true) {
      const item = await this.queue.get();
      if (item === DONE) {
        break;
      }
      yield item;
    }
    yield await task;
  }

  private started(queued = false): Promise<AiAgentResponse> {
    if (this.task === null) {
      const task = this.run(queued);
      task.catch(() => undefined);
      this.task = task;
    }
    return this.task;
  }

  private async run(queued: boolean): Promise<AiAgentResponse> {
    const sinks: AiEventSink[] = queued ? [...this.handlers, (event) => this.queue.put(event)] : [...this.handlers];
    try {
      return await this.driver(sinks, this.hookInputs);
    } finally {
      this.finished = true;
      if (queued) {
        this.queue.put(DONE);
      }
    }
  }
}
