
import { repr } from "@agent-harness/core/Authoring";
import type { AiCallError } from "@agent-harness/core/Authoring";
import { AiRole } from "@agent-harness/core/Authoring";
import type { AiMessage } from "@agent-harness/core/Authoring";
import { AiGraphEnteredEvent, AiGraphExitedEvent } from "../events/Kinds";
import type { AiTurnCause } from "../records/Cause";
import type { AiAgentContext } from "../records/Context";
import type { AiWaitingOn } from "../records/Suspension";
import { aiGraphStepNow, emitEvent } from "./StepEvents";
import type { AiNodeTransitions, AiTransition } from "./Transition";
import type { AiGraphStep } from "./Step";

const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const NOT_APPENDED: ReadonlySet<AiRole> = new Set([AiRole.SYSTEM]);

export type AiNodeInput = {
  readonly context: AiAgentContext;
};

export const AiOutcome = {
  Success: "success",
  Failed: "failed",
  Canceled: "canceled",
  Suspended: "suspended",
} as const;
export type AiOutcome = (typeof AiOutcome)[keyof typeof AiOutcome];

type AiNodeOutputBase = { readonly messages: readonly AiMessage[] };
export type AiNodeSucceeded = AiNodeOutputBase & {
  readonly outcome: typeof AiOutcome.Success;
  readonly error: null;
  readonly reason: null;
  readonly cause: null;
  readonly waiting: readonly [];
};
export type AiNodeFailed = AiNodeOutputBase & {
  readonly outcome: typeof AiOutcome.Failed;
  readonly error: AiCallError;
  readonly reason: null;
  readonly cause: AiTurnCause | null;
  readonly waiting: readonly [];
};
export type AiNodeCanceled = AiNodeOutputBase & {
  readonly outcome: typeof AiOutcome.Canceled;
  readonly error: AiCallError | null;
  readonly reason: string | null;
  readonly cause: AiTurnCause | null;
  readonly waiting: readonly [];
};
export type AiNodeSuspended = AiNodeOutputBase & {
  readonly outcome: typeof AiOutcome.Suspended;
  readonly error: null;
  readonly reason: null;
  readonly cause: null;
  readonly waiting: readonly [AiWaitingOn, ...AiWaitingOn[]];
};
export type AiNodeOutput = AiNodeSucceeded | AiNodeFailed | AiNodeCanceled | AiNodeSuspended;

export function aiNodeOutputSuccess(messages: Iterable<AiMessage> = []): AiNodeSucceeded {
  return { outcome: AiOutcome.Success, messages: [...messages], error: null, reason: null, cause: null, waiting: [] };
}

export function aiNodeOutputFailed(
  error: AiCallError,
  messages: Iterable<AiMessage> = [],
  options: { cause?: AiTurnCause | null } = {},
): AiNodeFailed {
  return { outcome: AiOutcome.Failed, error, messages: [...messages], reason: null, cause: options.cause ?? null, waiting: [] };
}

export function aiNodeOutputSuspended(waiting: Iterable<AiWaitingOn>, messages: Iterable<AiMessage> = []): AiNodeSuspended {
  const [first, ...rest] = [...waiting];
  if (first === undefined) {
    throw new Error("a node waits on something exactly when it suspends");
  }
  return { outcome: AiOutcome.Suspended, messages: [...messages], error: null, reason: null, cause: null, waiting: [first, ...rest] };
}

export function aiNodeOutputCanceled(
  reason: string | null = null,
  options: { error?: AiCallError | null; messages?: Iterable<AiMessage>; cause?: AiTurnCause | null } = {},
): AiNodeCanceled {
  return {
    outcome: AiOutcome.Canceled,
    reason,
    error: options.error ?? null,
    messages: [...(options.messages ?? [])],
    cause: options.cause ?? null,
    waiting: [],
  };
}

export const AiNodeOutput = {
  success: aiNodeOutputSuccess,
  failed: aiNodeOutputFailed,
  suspended: aiNodeOutputSuspended,
  canceled: aiNodeOutputCanceled,
} as const;

export class AiNodeContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiNodeContractError";
  }
}

function snakeCase(name: string): string {
  return name.replace(/(?<!^)(?=[A-Z])/g, "_").toLowerCase();
}

export abstract class AiNode {
  readonly name: string;
  readonly spends: boolean = false;
  readonly holds: boolean = false;
  readonly interruptible: boolean = true;

  constructor(name?: string | null) {
    if (this.invoke !== AiNode.prototype.invoke) {
      throw new TypeError(`${this.constructor.name} overrides invoke: a node writes run() and nothing else`);
    }
    if (name !== undefined && name !== null) {
      if (!NAME.test(name)) {
        throw new Error(`a node's name is a short token (letters, digits, \`_\`, \`-\`, \`.\`), not ${repr(name)}`);
      }
      this.name = name;
    } else {
      this.name = snakeCase(this.constructor.name);
    }
  }

  transitions(...transitions: AiTransition[]): AiNodeTransitions {
    return { node: this, transitions };
  }

  abstract run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput>;

  inputFor(context: AiAgentContext): AiNodeInput {
    return { context };
  }

  async invoke(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
    const turnStep = input.context.turn.spend.steps;
    const started = aiGraphStepNow(step);
    await emitEvent(step, AiGraphEnteredEvent, { node: this.name, step: turnStep, enteredBy: step.enteredBy });
    const output = await this.run(input, step);
    this.check(output);
    const elapsed = Math.max(0, Math.round(aiGraphStepNow(step).getTime() - started.getTime()));
    await emitEvent(step, AiGraphExitedEvent, {
      node: this.name,
      step: turnStep,
      outcome: output.outcome,
      elapsedMs: elapsed,
    });
    return output;
  }

  private check(output: AiNodeOutput): void {
    const wrong = output.messages.filter((message) => NOT_APPENDED.has(message.role)).map((message) => message.role.value);
    if (wrong.length > 0) {
      throw new AiNodeContractError(`${this.name}: a node appends no ${repr(wrong)} message`);
    }
  }

  toString(): string {
    return `<node ${this.name}>`;
  }
}
