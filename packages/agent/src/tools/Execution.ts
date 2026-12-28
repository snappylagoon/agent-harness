import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { AiToolResultSchema } from "@agent-harness/core/Authoring";
import { span } from "@agent-harness/core/Authoring";
import type { IAgentAssignmentRunner, LegacyAssignmentRunner } from "../AgentAssignments";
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


// The agent package does not import storage: a lease timeout is matched by its name, as the unit of work does.
function isLeaseTimeout(error: unknown): boolean {
  for (let current: unknown = error, depth = 0; current instanceof Error && depth < 5; current = current.cause, depth += 1) {
    if (current.name === "LeaseTimeoutError") return true;
  }
  return false;
}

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
      current.set("agent_kit.tool.status", "error");
      if (isLeaseTimeout(error)) {
        return aiToolFailedWith(AiToolErrorKind.Timeout, AiErrorCode.DatabaseBusy, "the database was busy: try this tool call again", true);
      }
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

export type DetachedToolCall = {
  readonly call: AiToolCall;
  readonly outcome: Promise<AiToolOutcome>;
  readonly controller: AbortController;
  readonly startedAtMs: number;
};

export const BatchStopReason = {
  Cancel: "cancel",
  Interrupt: "interrupt",
} as const;
export type BatchStopReason = (typeof BatchStopReason)[keyof typeof BatchStopReason];

export class AiToolBatch {
  stopped = false;

  private readonly bound: Semaphore;

  private waiting = new Set<AiToolCall>();

  private readonly running = new Map<string, { readonly call: AiToolCall; readonly controller: AbortController; readonly outcome: Promise<AiToolOutcome>; readonly startedAtMs: number }>();

  private finished: Finished[] = [];

  private readonly detached: DetachedToolCall[] = [];

  private closed = false;

  private detachOnClose = false;

  private wake: (() => void) | null = null;

  constructor(
    private readonly runtime: IAiToolRuntime | null | undefined,
    private readonly enabled: AiToolList,
    private readonly options: {
      limit: number;
      onStart: (call: AiToolCall) => Promise<void>;
      jobs?: IAiJobHost | null;
      assignments?: IAgentAssignmentRunner | null;
      delegates?: LegacyAssignmentRunner | null;
      conversationId?: string | null;
      permissions?: AiPermissionSettings | null;
    },
  ) {
    this.bound = new Semaphore(options.limit);
  }

  get detachedCalls(): readonly DetachedToolCall[] {
    return this.detached;
  }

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
    this.running.delete(finished.call.toolUseId);
    if (this.closed || !this.waiting.delete(finished.call)) {
      return;
    }
    this.finished.push(finished);
    this.wake?.();
  }

  async *results(
    stop?: Promise<unknown> | null,
    options?: { readonly detachRunning?: () => boolean },
  ): AsyncGenerator<[AiToolCall, AiToolOutcome]> {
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
          this.detachOnClose = options?.detachRunning?.() === true;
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

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    for (const active of this.running.values()) {
      if (this.detachOnClose) {
        this.detached.push(active);
      } else {
        active.controller.abort();
      }
    }
    this.running.clear();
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
        return aiToolFailedWith(AiToolErrorKind.Target, "abandoned", "the batch was closed before this call started", false);
      }
      const controller = new AbortController();
      const startedAtMs = Date.now();
      await this.options.onStart(call);
      if (this.closed) {
        controller.abort();
        return aiToolFailedWith(AiToolErrorKind.Target, "abandoned", "the batch was closed before this call started", false);
      }
      const invocation: AiToolInvocation = Object.freeze({
        callId: call.callId,
        tool: call.name,
        input: call.input,
        enabled: this.enabled,
        deadline: null,
        caller: call.caller,
        signal: controller.signal,
        ...(this.options.jobs ? { jobs: this.options.jobs } : {}),
        ...(this.options.assignments ? { assignments: this.options.assignments } : {}),
        ...(this.options.delegates ? { delegates: this.options.delegates } : {}),
        ...(this.options.conversationId ? { conversationId: this.options.conversationId } : {}),
        ...(this.options.permissions ? { permissions: this.options.permissions } : {}),
      });
      const outcome = invokeSafely(this.runtime, invocation, { defer: true });
      this.running.set(call.toolUseId, { call, controller, outcome, startedAtMs });
      return await outcome;
    } finally {
      this.bound.release();
    }
  }
}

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

