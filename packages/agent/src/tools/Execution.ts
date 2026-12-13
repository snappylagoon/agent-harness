import { AiToolResultSchema } from "@agent-harness/core/Messages";
import { span } from "@agent-harness/core/Tracing";
import type { IAiDelegateRunner } from "../Delegates";
import { AiToolCallState, aiToolCallErrorResult, aiToolCallMoved, type AiToolCall } from "./Call";
import {
  AiToolErrorKind,
  aiToolErrorForModel,
  aiToolFailedWith,
  type AiToolCompleted,
  type AiToolFailed,
  type AiToolInvocation,
  type AiToolList,
  type AiToolOutcome,
  type IAiToolRuntime,
} from "./Contract";
import type { IAiJobHost } from "./Jobs";
import type { AiPermissionSettings } from "./Permissions";
import { SEPARATOR } from "./Router";

/**
 * Running a batch of calls: at most N at once, each outcome as it arrives, a stop that ends the wait.
 *
 * The runtime port runs one call (`IAiToolRuntime.invoke`). This is the policy over it that every loop needs, whatever
 * runtime or router stands behind the port: a bound on how many run at once, the failure a missing runtime or a runtime
 * that throws becomes, and a wait that a cancel ends at once. The events, the messages and what a failure means to the
 * model stay with the caller, which learns of a call starting through `onStart`:
 *
 *     const batch = new AiToolBatch(runtime, enabled, { limit: 4, onStart: announce });
 *     batch.dispatch(call);                                 // a call that is `running`; it starts when it has a slot
 *     for await (const [call, outcome] of batch.results(stop)) { ... }   // in the order they finish
 *     batch.stopped;                                        // `stop` ended the wait with calls still running
 *
 * `close()` abandons whatever is still running (a JavaScript promise cannot be canceled: a call not yet started never
 * starts, one started finishes and is ignored), and `results` does it when it ends; call it yourself when the caller
 * throws before reading them all. An error thrown by `onStart` is the caller's, and reaches it from `results`.
 */

/**
 * One call run by `runtime`, whatever it does: the one place the rules for a runtime that misbehaves live, so every loop
 * (the graph, a CLI host) answers the same way.
 *
 * - **No runtime** is `no_runtime` (denied): nothing runs here.
 * - **A runtime that throws** is `runtime_raised` (target): still one result for the model, never an exception for the loop.
 * - **A deferred answer** is `deferral_unavailable` (target), unless the caller can wait for it (`defer: true`): a loop
 *   that cannot suspend has nothing to do with a promise of an answer later.
 */
export async function invokeSafely(
  runtime: IAiToolRuntime | null | undefined,
  invocation: AiToolInvocation,
  options: { defer: true },
): Promise<AiToolOutcome>;
export async function invokeSafely(
  runtime: IAiToolRuntime | null | undefined,
  invocation: AiToolInvocation,
  options?: { defer?: false },
): Promise<AiToolCompleted | AiToolFailed>;
export async function invokeSafely(
  runtime: IAiToolRuntime | null | undefined,
  invocation: AiToolInvocation,
  options: { defer?: boolean } = {},
): Promise<AiToolOutcome> {
  if (runtime === null || runtime === undefined) {
    return aiToolFailedWith(AiToolErrorKind.Denied, "no_runtime", "no tools run here", false);
  }
  const name = invocation.tool;
  const target = name.includes(SEPARATOR) ? name.split(SEPARATOR)[0] : null;
  const outcome = await span("tool_call", { "agent_kit.tool.name": name, "agent_kit.tool.target": target }, async (current) => {
    try {
      const answered = await runtime.invoke(invocation);
      current.set("agent_kit.tool.status", answered.kind === "failed" ? "error" : "success");
      return answered;
    } catch (error) {
      // the runtime threw instead of answering: still one result for the model
      current.set("agent_kit.tool.status", "error");
      return aiToolFailedWith(
        AiToolErrorKind.Target,
        "runtime_raised",
        error instanceof Error ? error.message : String(error),
        false,
      );
    }
  });
  if (outcome.kind === "deferred" && options.defer !== true) {
    return aiToolFailedWith(AiToolErrorKind.Target, "deferral_unavailable", "the tool deferred its answer", false);
  }
  return outcome;
}

/** Counts how many may run at once. */
class Semaphore {
  private free: number;

  private readonly queue: (() => void)[] = [];

  constructor(limit: number) {
    this.free = limit;
  }

  async acquire(): Promise<void> {
    if (this.free > 0) {
      this.free -= 1;
      return;
    }
    await new Promise<void>((resolve) => {
      this.queue.push(resolve);
    });
  }

  release(): void {
    const next = this.queue.shift();
    if (next !== undefined) {
      next();
    } else {
      this.free += 1;
    }
  }
}

type Finished = { readonly call: AiToolCall; readonly outcome: AiToolOutcome } | { readonly call: AiToolCall; readonly error: unknown };

export class AiToolBatch {
  /** `stop` ended the wait with calls still running. */
  stopped = false;

  private readonly bound: Semaphore;

  private waiting = new Set<AiToolCall>();

  private finished: Finished[] = [];

  private closed = false;

  /** Fires when the batch is closed: every call still running is given up, and a runtime may stop its work. */
  private readonly abort = new AbortController();

  private wake: (() => void) | null = null;

  constructor(
    private readonly runtime: IAiToolRuntime | null | undefined,
    private readonly enabled: AiToolList,
    private readonly options: {
      limit: number;
      onStart: (call: AiToolCall) => Promise<void>;
      /** Where a background tool starts its jobs. */
      jobs?: IAiJobHost | null;
      /** What runs a delegate in a child session. */
      delegates?: IAiDelegateRunner | null;
      /** The conversation the batch runs in. */
      conversationId?: string | null;
      /** The run's effective grant, inherited by bare in-memory delegates. */
      permissions?: AiPermissionSettings | null;
    },
  ) {
    this.bound = new Semaphore(options.limit);
  }

  /** Start `call` (a `running` one) as soon as it has a slot. */
  dispatch(call: AiToolCall): void {
    this.waiting.add(call);
    void this.run(call).then(
      (outcome) => {
        this.settle({ call, outcome });
      },
      (error: unknown) => {
        this.settle({ call, error });
      },
    );
  }

  private settle(finished: Finished): void {
    if (this.closed || !this.waiting.delete(finished.call)) {
      return;
    }
    this.finished.push(finished);
    this.wake?.();
  }

  /**
   * Each call with its outcome, as it finishes. When `stop` finishes first the rest are abandoned, `stopped` is set, and
   * nothing more is yielded.
   */
  async *results(stop?: Promise<unknown> | null): AsyncGenerator<[AiToolCall, AiToolOutcome]> {
    let stopDone = false;
    if (stop !== null && stop !== undefined) {
      const done = (): void => {
        stopDone = true;
        this.wake?.();
      };
      stop.then(done, done);
    }
    try {
      while (this.waiting.size > 0 || this.finished.length > 0) {
        // the calls that finished, not the stop
        while (this.finished.length > 0) {
          const item = this.finished.shift();
          if (item === undefined) {
            break;
          }
          if ("error" in item) {
            throw item.error;
          }
          yield [item.call, item.outcome];
        }
        if (this.waiting.size > 0 && stopDone) {
          this.stopped = true;
          break;
        }
        if (this.waiting.size > 0 && this.finished.length === 0) {
          await new Promise<void>((resolve) => {
            this.wake = resolve;
          });
          this.wake = null;
        }
      }
    } finally {
      this.close();
    }
  }

  /** Abandon every call still running. */
  close(): void {
    this.abort.abort();
    this.closed = true;
    this.waiting.clear();
    this.finished = [];
  }

  private async run(call: AiToolCall): Promise<AiToolOutcome> {
    if (this.runtime === null || this.runtime === undefined) {
      return aiToolFailedWith(AiToolErrorKind.Denied, "no_runtime", "no tools run here", false);
    }
    await this.bound.acquire();
    try {
      if (this.closed) {
        // abandoned before it had a slot: it never starts
        return aiToolFailedWith(AiToolErrorKind.Target, "abandoned", "the batch was closed before this call started", false);
      }
      // it has its slot: only now is it running
      await this.options.onStart(call);
      const invocation: AiToolInvocation = Object.freeze({
        callId: call.callId,
        tool: call.name,
        input: call.input,
        enabled: this.enabled,
        deadline: null,
        caller: call.caller,
        signal: this.abort.signal,
        ...(this.options.jobs ? { jobs: this.options.jobs } : {}),
        ...(this.options.delegates ? { delegates: this.options.delegates } : {}),
        ...(this.options.conversationId ? { conversationId: this.options.conversationId } : {}),
        ...(this.options.permissions ? { permissions: this.options.permissions } : {}),
      });
      // the loop can wait for a deferred answer
      return await invokeSafely(this.runtime, invocation, { defer: true });
    } finally {
      this.bound.release();
    }
  }
}

/**
 * The call in its terminal state, from what its runtime answered: `succeeded` with the output, or `failed` with the
 * error, and in both the result the model reads, which lands in message `resultId`.
 */
export function ended(
  call: AiToolCall,
  outcome: AiToolCompleted | AiToolFailed,
  options: { resultId: string; now: Date },
): AiToolCall {
  if (outcome.kind === "completed") {
    const result = AiToolResultSchema.parse({ toolUseId: call.toolUseId, output: outcome.output });
    return aiToolCallMoved(call, AiToolCallState.Succeeded, {
      result,
      resultMessageId: options.resultId,
      resolvedAt: options.now,
    });
  }
  return aiToolCallMoved(call, AiToolCallState.Failed, {
    error: outcome.error,
    result: aiToolCallErrorResult(call, aiToolErrorForModel(outcome.error)),
    resultMessageId: options.resultId,
    resolvedAt: options.now,
  });
}

