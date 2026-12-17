/**
 * `AiAgentRun`: one turn, as a value the caller can await, iterate, observe and cancel.
 *
 * `AiCall`'s shape one level up:
 *
 *     const response = await agent.request("Why did checkout fail?");
 *     for await (const item of agent.request("And before it?", { previous: response })) {
 *       // every AiAgentEvent in seq order, then the response, last
 *     }
 *     const run = agent.request("Summarise").onEvent(show);
 *     run.cancel("user pressed stop");           // the model stops; the run ends `canceled`
 *
 * It runs once, when first awaited or iterated; awaiting it again returns the same response. Handlers are attached before
 * it runs: `onEvent`, `on(kind)`, or the named ones (`onTurnEnd`, `onToolResult`, ...). `cancel` stops it.
 *
 * A run is a thenable (`await run`), and an async iterable (`for await (const item of run)`).
 */

import type { AiCaller } from "@agent-harness/core/Caller";
import { AiRole, aiMessageFromText, aiMessageWithCaller } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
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

/** The end of a run's event stream, on its queue. */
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

  /** The turn's id, known before the run starts; the response's `id`. */
  get id(): string {
    return this.turnId;
  }

  get done(): boolean {
    return this.task !== null && this.finished;
  }

  /** An observer for this run only, called with every event it covers in `seq` order. */
  protected add(handler: AiEventSink, sink: AiEventSink): AiAgentRun {
    // a run keeps no list of what it was given by: only `Agent` takes a handler off again
    void handler;
    if (this.task !== null) {
      throw new Error("attach handlers before the run starts");
    }
    this.handlers.push(sink);
    return this;
  }

  /** A hook that reacts to `event` in this run only (`hooks/Dispatcher.ts`): it cannot change the outcome. Attach before the run starts. */
  onHook(event: HookEventName | string, handler: HookHandler, options: HookOptions = {}): AiAgentRun {
    return this.addHook(hookInputOf(HookKind.Observe, event, handler, options));
  }

  /** A hook that decides at `event` in this run only: it runs in the order given, after the agent's and the host's. Attach before the run starts. */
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

  /**
   * Stop the run: a model call in flight is canceled, and the run ends `canceled` at the next gate. `false` when a cancel
   * was already asked for, or the run has ended.
   */
  cancel(reason = "canceled"): boolean {
    if (this.done && !("settle" in this.later)) {
      return false;
    }
    // a turn that ended with side calls still running stops them too
    return this.cancellation.cancel(reason);
  }

  /**
   * Add to what the run is doing: `message` is said before the next model call, once no tool batch is open. `false` when
   * the run has ended (nothing is left to steer): say it in the next turn.
   */
  inject(message: string | AiMessage, options: { by?: AiCaller | null; ref?: string | null } = {}): boolean {
    return this.steer(AiAgentCommandName.Inject, message, null, options.by ?? null, options.ref ?? null);
  }

  /**
   * Change the goal: after the node that is running, the open calls are abandoned (answered with an error that says why),
   * `message` is said, and the run starts again from its entry. Work already dispatched is not recalled. `false` when the run
   * has ended.
   */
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
    return this.steering.submit(aiSteer(command, said, { reason, by: by !== null ? by.id : null, ref }));
  }

  /**
   * The response once every side call the turn left running (`conversationGraph({ settle: "later" })`) has finished, with
   * their records on its context. The turn's own response, when there were none. Cancel still stops them.
   */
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
      // already running without a queue: only the response is left to give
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
      // the rejection is read where the run is awaited or iterated; this only keeps it from being reported before then
      task.catch(() => undefined);
      this.task = task;
    }
    return this.task;
  }

  private async run(queued: boolean): Promise<AiAgentResponse> {
    // the queue is a sink only for a run that is iterated: an awaited one would keep every event for nobody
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
