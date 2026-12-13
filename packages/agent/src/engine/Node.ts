/**
 * `AiNode`: what a node is: the one interface every node in a graph implements.
 *
 * A node reads the context and returns the messages it adds, and how it went (`AiOutcome`: success, failed or
 * canceled). It never rebuilds the context: the graph appends what it returns, then follows the transition the move
 * selects, unless the node failed or was canceled, which end the turn. So a node cannot move the turn's step or edit its
 * calls: there is no way to write either, rather than a rule that checks it did not.
 *
 *     class Greet extends AiNode {
 *       async run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput> {
 *         return AiNodeOutput.success([aiMessageFromText(AiRole.ASSISTANT, "Hello.")]);
 *       }
 *     }
 *
 * A node finds what it needs in the context by content type (the latest `AiToolUse`s, the latest `AiGenerated`), never
 * by asking which node ran. `AiNodeInput` and `AiNodeOutput` are the interface's defaults; a subclass of either may add
 * computed views over what it holds, never new data, because data travels in messages.
 *
 * Around `run`, on every call: `graph.entered`; `run`; the check that it appends no `system` message, which throws
 * `AiNodeContractError` (a loop bug) when broken; `graph.exited`, with the outcome and how long the node took. `invoke`
 * is final (Python's `__call__`): a subclass that overrides it is refused at construction.
 */

import { repr } from "@agent-harness/core/Base";
import type { AiCallError } from "@agent-harness/core/Errors";
import { AiRole } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { AiGraphEnteredEvent, AiGraphExitedEvent } from "../events/Kinds";
import type { AiTurnCause } from "../records/Cause";
import type { AiAgentContext } from "../records/Context";
import type { AiWaitingOn } from "../records/Suspension";
import { aiGraphStepNow, emitEvent } from "./Step";
import type { AiNodeTransitions, AiTransition } from "./Transition";
import type { AiGraphStep } from "./Step";

const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
// the agent's own, never a node's; a `user` message is the loop's request
const NOT_APPENDED: ReadonlySet<AiRole> = new Set([AiRole.SYSTEM]);

/** What every node takes: the conversation and its `step` messages so far. */
export type AiNodeInput = {
  readonly context: AiAgentContext;
};

/**
 * How a node went. Four words, the same in every graph, and the engine's: transitions never read it.
 *
 * `Success` takes the node's transitions. `Suspended` stops the run where it is, with nothing closed, until a person has
 * answered (`AiAgent.resume` enters the node again). Anything else ends the turn, before they are asked.
 */
export const AiOutcome = {
  /** It did its work. */
  Success: "success",
  /** It could not: the turn ends `failed`, with the node's `error`. */
  Failed: "failed",
  /** It stopped, or a person said no: the turn ends `canceled`, with the node's `reason`. */
  Canceled: "canceled",
  /** It cannot go on until a person answers: the run stops, its calls open. */
  Suspended: "suspended",
} as const;
export type AiOutcome = (typeof AiOutcome)[keyof typeof AiOutcome];

/**
 * What every node returns: how it went, and the messages it adds, in order. A union on `outcome`, one member per way a
 * node goes, carrying only the fields that way allows (the rest are the literal `null` or `[]`):
 *
 * | outcome | error | reason | cause | waiting |
 * |---|---|---|---|---|
 * | success | null | null | null | none |
 * | failed | why it failed | null | the label, when the node knows it better than its error | none |
 * | canceled | what stopped it, or null | its own reason (a person's decline), or null | the label, when it is not the caller's cancel | none |
 * | suspended | null | null | null | every outstanding ask of its batch (at least one) |
 *
 * Built with `AiNodeOutput.success`, `failed`, `suspended` or `canceled`: a node that waits on nothing cannot suspend, and a
 * failure always says why, because the constructors are the only way to make a member.
 *
 * A plain value, not a zod schema (a deviation from PORTING.md): a node's messages are already validated, and parsing
 * them again would rebuild them.
 */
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
  /** What the stop was: a canceled model call says it (the turn's own error is only a failed node's). */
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
  /** What a suspended node waits on: every outstanding ask of its batch. */
  readonly waiting: readonly [AiWaitingOn, ...AiWaitingOn[]];
};
export type AiNodeOutput = AiNodeSucceeded | AiNodeFailed | AiNodeCanceled | AiNodeSuspended;

/** The node did its work, and adds `messages`. */
export function aiNodeOutputSuccess(messages: Iterable<AiMessage> = []): AiNodeSucceeded {
  return { outcome: AiOutcome.Success, messages: [...messages], error: null, reason: null, cause: null, waiting: [] };
}

/**
 * The node could not do its work: the turn ends `failed` with `error`, after `messages` are recorded. `cause` labels it;
 * left out, it is read from `error` (`records/Cause`).
 */
export function aiNodeOutputFailed(
  error: AiCallError,
  messages: Iterable<AiMessage> = [],
  options: { cause?: AiTurnCause | null } = {},
): AiNodeFailed {
  return { outcome: AiOutcome.Failed, error, messages: [...messages], reason: null, cause: options.cause ?? null, waiting: [] };
}

/** The node cannot go on until a person answers `waiting`: the run stops here, after `messages` are recorded. */
export function aiNodeOutputSuspended(waiting: Iterable<AiWaitingOn>, messages: Iterable<AiMessage> = []): AiNodeSuspended {
  const [first, ...rest] = [...waiting];
  if (first === undefined) {
    throw new Error("a node waits on something exactly when it suspends");
  }
  return { outcome: AiOutcome.Suspended, messages: [...messages], error: null, reason: null, cause: null, waiting: [first, ...rest] };
}

/**
 * The node stopped: the turn ends `canceled`, with `reason` when the node has one of its own, and `cause` when it is not
 * the caller's cancel (a person's decline is `approval_declined`).
 */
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

/** The constructors, as Python's classmethods: `AiNodeOutput.success(messages)`. */
export const AiNodeOutput = {
  success: aiNodeOutputSuccess,
  failed: aiNodeOutputFailed,
  suspended: aiNodeOutputSuspended,
  canceled: aiNodeOutputCanceled,
} as const;

/** A node broke a rule every node follows. Never the run's failure: a bug in the loop. */
export class AiNodeContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiNodeContractError";
  }
}

/** `RunTools` becomes `run_tools`. */
function snakeCase(name: string): string {
  return name.replace(/(?<!^)(?=[A-Z])/g, "_").toLowerCase();
}

export abstract class AiNode {
  /** A short token. Default: the class name in snake_case (`RunTools` is `run_tools`); `new Foo({ name })` names one instance. */
  readonly name: string;
  /** A model call: the graph checks the budget before it. */
  readonly spends: boolean = false;
  /** Waits for a person: its time is kept out of the turn's `max_seconds`. */
  readonly holds: boolean = false;
  /** A cancel may end the run after it; false while work is in flight. */
  readonly interruptible: boolean = true;

  constructor(name?: string | null) {
    if (this.invoke !== AiNode.prototype.invoke) {
      throw new TypeError(`${this.constructor.name} overrides invoke: a node writes run() and nothing else`);
    }
    if (name !== undefined && name !== null) {
      if (!NAME.test(name)) {
        throw new Error(`a node's name is a short token (letters, digits, \`_\`, \`-\`, \`.\`), not ${repr(name)}`);
      }
      // the instance's own: two nodes of one class, each in the graph by its name
      this.name = name;
    } else {
      this.name = snakeCase(this.constructor.name);
    }
  }

  /** This node's ways out, in priority order: `GENERATE.transitions(to(X, { when }), to(Y))`. */
  transitions(...transitions: AiTransition[]): AiNodeTransitions {
    return { node: this, transitions };
  }

  /** The node itself. Reports through `emitEvent`; returns how it went and the messages it adds. */
  abstract run(input: AiNodeInput, step: AiGraphStep): Promise<AiNodeOutput>;

  /** This node's input over `context`: what the graph builds before calling it. */
  inputFor(context: AiAgentContext): AiNodeInput {
    return { context };
  }

  /** Run the node, announced and checked: what the graph calls (Python's `__call__`). Final. */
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
