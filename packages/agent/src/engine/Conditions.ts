/**
 * Conditions: the question a transition asks of a move, in the one shape every route shares.
 *
 * A condition is a function of the move, `(move) => boolean`, sync or async. Anywhere the kit takes one it takes any such
 * callable, so a one-off rule is one line, and a rule worth a name is made with `condition`:
 *
 *     when: (m) => aiMoveAnswerText(m).length > 4000                       // one-off; the label describes it
 *
 *     const tokensLeftBelow = condition(
 *       (n: number) => `tokens left below ${n}`,                           // the description, from the arguments
 *       (m, n) => aiMoveRemaining(m).tokens < n,                           // the first parameter is the move,
 *     );                                                                   // the rest become the factory's arguments
 *     when: tokensLeftBelow(500).and(hasToolCalls().not())                 // named, described, composable
 *
 *     const policyAllows = condition(
 *       "the policy allows it",
 *       async (m) => policy.check(aiMoveToolCalls(m)),                     // async: the graph awaits it
 *       { timeout: 5 },
 *     );
 *
 * Python's `@condition("... {n}")` fills `{placeholders}` from the argument names; a TS function has none at run time, so
 * the description is either a string or a function of the arguments.
 *
 * The rules a condition keeps:
 *
 * - **Pure with respect to the run.** It reads the move (the context after the node, the node's output) and never writes
 *   it: the transcript is the state, and a route is a function of it.
 * - **Async ones run in order, and only up to the one that wins.** A transition after the winner is never asked, so a slow
 *   check costs nothing unless it is reached.
 * - **One that throws, or does not answer in time, is a failure and never a "no".** Reading it as false would send the turn
 *   down a different route in silence; `AiConditionError` says which condition, and the graph ends the turn `failed` with
 *   `routing_failed`.
 * - **Composition keeps both.** `and`, `or` and `not` of sync conditions stay sync; if any operand is async the result is
 *   async, short-circuiting like JavaScript's own operators.
 */

import { withTimeout } from "@agent-harness/core/Async";
import { repr } from "@agent-harness/core/Base";
import { aiMessageExtensions, aiMessageToolUses } from "@agent-harness/core/Messages";
import type { AiStopReason } from "@agent-harness/core/generation/index";
import { AiClassifiedExtension, AiDecidedExtension, titled } from "../records/Messages";
import { exhaustedBy } from "./Budget";
import type { AiMove } from "./Move";
import { aiMoveAnswer, aiMoveLastGeneration } from "./Move";

export type AiConditionTest = (move: AiMove) => unknown;

/** A condition threw, or did not answer in time. `condition` is its description, `edge` the transition that asked (set by the graph), and `cause` why. */
export class AiConditionError extends Error {
  readonly condition: string;
  /** Set by the graph: the edge that asked. */
  edge: string | null = null;

  constructor(condition: string, cause: unknown) {
    const name = cause instanceof Error ? cause.name : typeof cause;
    const said = cause instanceof Error ? cause.message : String(cause);
    super(`the condition ${repr(condition)} failed: ${name}: ${said}`, { cause });
    this.name = "AiConditionError";
    this.condition = condition;
  }
}

class ConditionTimeout extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TimeoutError";
  }
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function";
}

function isAsyncFunction(test: (...args: never[]) => unknown): boolean {
  return test.constructor.name === "AsyncFunction";
}

/** A predicate over the move, with a description. Combine with `and`, `or` and `not`. */
export class AiCondition {
  readonly isAsync: boolean;

  constructor(
    private readonly test: AiConditionTest,
    private readonly description: string,
    private readonly timeout: number | null = null,
  ) {
    this.isAsync = isAsyncFunction(test);
  }

  /** The answer, for a sync condition. An async one must be awaited through `evaluate`. */
  check(move: AiMove): boolean {
    const result = this.test(move);
    if (isThenable(result)) {
      // a promise nobody reads must not become an unhandled rejection
      Promise.resolve(result).catch(() => undefined);
      throw new TypeError(`${repr(this.description)} is async: use \`await condition.evaluate(move)\``);
    }
    return !!result;
  }

  /** The answer, sync or async. `timeout` (seconds) is the graph's default for one that has none of its own. */
  async evaluate(move: AiMove, timeout: number | null = null): Promise<boolean> {
    const limit = this.timeout !== null ? this.timeout : timeout;
    try {
      let result = this.test(move);
      if (isThenable(result)) {
        const pending = result;
        result = limit ? await withTimeout(limit, () => pending, () => new ConditionTimeout(`no answer in ${limit} s`)) : await pending;
      }
      return !!result;
    } catch (error) {
      if (error instanceof AiConditionError) {
        throw error;
      }
      if (error instanceof ConditionTimeout) {
        throw new AiConditionError(this.description, new ConditionTimeout(error.message));
      }
      // a rule that breaks is a failure to route, never an answer
      throw new AiConditionError(this.description, error);
    }
  }

  describe(): string {
    return this.description;
  }

  and(other: AiCondition): AiCondition {
    return combine(this, other, `(${this.description} and ${other.describe()})`, true);
  }

  or(other: AiCondition): AiCondition {
    return combine(this, other, `(${this.description} or ${other.describe()})`, false);
  }

  not(): AiCondition {
    if (this.isAsync) {
      return new AiCondition(async (move: AiMove): Promise<boolean> => !(await this.evaluate(move)), `not ${this.description}`);
    }
    return new AiCondition((move: AiMove): boolean => !this.check(move), `not ${this.description}`);
  }
}

function combine(left: AiCondition, right: AiCondition, description: string, allOf: boolean): AiCondition {
  if (left.isAsync || right.isAsync) {
    const eitherAsync = async (move: AiMove): Promise<boolean> => {
      const first = await left.evaluate(move);
      // `and` stops on a no, `or` on a yes
      if (first !== allOf) {
        return first;
      }
      return right.evaluate(move);
    };
    return new AiCondition(eitherAsync, description);
  }
  const bothSync = (move: AiMove): boolean => {
    const first = left.check(move);
    if (first !== allOf) {
      return first;
    }
    return right.check(move);
  };
  return new AiCondition(bothSync, description);
}

/**
 * `value` as a condition: itself, or a callable wrapped and described by `description`, else by its name (a lambda is "a
 * custom rule"; a transition's label describes it better, and the graph uses it).
 */
export function asCondition(value: AiCondition | AiConditionTest, description?: string | null): AiCondition {
  if (value instanceof AiCondition) {
    return value;
  }
  if (typeof value !== "function") {
    throw new TypeError(`a condition is a callable taking the move, not ${typeof value}`);
  }
  return new AiCondition(value, description || named(value));
}

function named(fn: AiConditionTest): string {
  const name = fn.name;
  return !name || name === "anonymous" ? "a custom rule" : name.replaceAll("_", " ");
}

/**
 * Make a function of the move a named condition. Its first parameter is the move; the others become the arguments of the
 * factory it turns into, and fill `description` when that is a function of them. `options.timeout` (seconds) is the most
 * an async one may take (the graph's `conditionTimeout` when not given).
 */
export function condition<A extends unknown[]>(
  description: string | ((...args: A) => string),
  test: (move: AiMove, ...args: A) => unknown,
  options: { timeout?: number | null } = {},
): (...args: A) => AiCondition {
  const timeout = options.timeout ?? null;
  return (...args: A): AiCondition => {
    const said = typeof description === "function" ? description(...args) : description;
    if (isAsyncFunction(test)) {
      const testAsync = async (move: AiMove): Promise<boolean> => !!(await test(move, ...args));
      return new AiCondition(testAsync, said, timeout);
    }
    return new AiCondition((move: AiMove): unknown => test(move, ...args), said, timeout);
  };
}

// ── the built-in conditions: the questions every graph asks ──────────────────────────────────────────

/** The turn's last assistant message asks for tools. */
export const hasToolCalls = condition("the answer asks for tools", (move: AiMove): boolean => {
  const answer = aiMoveAnswer(move);
  return answer !== null && aiMessageToolUses(answer).length > 0;
});

/** The latest generation this turn stopped for one of `reasons`. */
export function stopReasonIs(...reasons: AiStopReason[]): AiCondition {
  const wanted = new Set(reasons);
  const test = (move: AiMove): boolean => {
    const generated = aiMoveLastGeneration(move);
    return generated !== null && wanted.has(generated.stopReason);
  };
  return new AiCondition(test, `stop reason is ${[...wanted].sort().join(" or ")}`);
}

/** A `classify` node chose one of `labels` this turn (the latest one, or the one named `node`'s). */
export function labelIs(labels: Iterable<string>, options: { node?: string | null } = {}): AiCondition {
  const wanted = new Set(labels);
  const node = options.node ?? null;
  const test = (move: AiMove): boolean => {
    let found: { readonly label: string } | null = null;
    for (const message of move.context.turn.messages) {
      for (const part of aiMessageExtensions(message, AiClassifiedExtension)) {
        if (node === null || part.node === node) {
          found = part;
        }
      }
    }
    return found !== null && wanted.has(found.label);
  };
  const where = node ? ` of ${node}` : "";
  return new AiCondition(test, `the classification${where} is ${[...wanted].sort().join(" or ")}`);
}

/** A `decide` node said yes this turn (the latest one, or the one named `node`'s). */
export function decidedYes(node: string | null = null): AiCondition {
  const test = (move: AiMove): boolean => {
    let found: { readonly yes: boolean } | null = null;
    for (const message of move.context.turn.messages) {
      for (const part of aiMessageExtensions(message, AiDecidedExtension)) {
        if (node === null || part.node === node) {
          found = part;
        }
      }
    }
    return found !== null && found.yes;
  };
  return new AiCondition(test, `the decision${node ? ` of ${node}` : ""} is yes`);
}

/** No `title` node has named the conversation: nothing on the whole record says so. */
export const notTitled = condition("the conversation has no title yet", (move: AiMove): boolean => {
  return titled(move.context.messages) === null;
});

/** A cancel was asked for. */
export const canceled = condition("a cancel was asked for", (move: AiMove): boolean => {
  return move.step.cancellation.requested !== null;
});

/** The node that just ran left nothing in flight, so the run may end after it. */
export const interruptible = condition("nothing is in flight", (move: AiMove): boolean => move.node.interruptible);

/** An allowance of the turn's budget is used up: steps, tokens, cost or seconds. */
export const budgetSpent = condition("the budget is spent", (move: AiMove): boolean => {
  return exhaustedBy(move.context, move.now) !== null;
});
