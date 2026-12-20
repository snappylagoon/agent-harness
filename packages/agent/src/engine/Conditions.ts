
import { withTimeout } from "@agent-harness/core/Async";
import { repr } from "@agent-harness/core/Base";
import { aiMessageExtensions, aiMessageToolUses } from "@agent-harness/core/Messages";
import type { AiStopReason } from "@agent-harness/core/generation/index";
import { AiClassifiedExtension, AiDecidedExtension, titled } from "../records/Messages";
import { exhaustedBy } from "./Budget";
import type { AiMove } from "./Move";
import { aiMoveAnswer, aiMoveLastGeneration } from "./Move";

export type AiConditionTest = (move: AiMove) => unknown;

export class AiConditionError extends Error {
  readonly condition: string;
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

export class AiCondition {
  readonly isAsync: boolean;

  constructor(
    private readonly test: AiConditionTest,
    private readonly description: string,
    private readonly timeout: number | null = null,
  ) {
    this.isAsync = isAsyncFunction(test);
  }

  check(move: AiMove): boolean {
    const result = this.test(move);
    if (isThenable(result)) {
      Promise.resolve(result).catch(() => undefined);
      throw new TypeError(`${repr(this.description)} is async: use \`await condition.evaluate(move)\``);
    }
    return !!result;
  }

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


export const hasToolCalls = condition("the answer asks for tools", (move: AiMove): boolean => {
  const answer = aiMoveAnswer(move);
  return answer !== null && aiMessageToolUses(answer).length > 0;
});

export function stopReasonIs(...reasons: AiStopReason[]): AiCondition {
  const wanted = new Set(reasons);
  const test = (move: AiMove): boolean => {
    const generated = aiMoveLastGeneration(move);
    return generated !== null && wanted.has(generated.stopReason);
  };
  return new AiCondition(test, `stop reason is ${[...wanted].sort().join(" or ")}`);
}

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

export const notTitled = condition("the conversation has no title yet", (move: AiMove): boolean => {
  return titled(move.context.messages) === null;
});

export const canceled = condition("a cancel was asked for", (move: AiMove): boolean => {
  return move.step.cancellation.requested !== null;
});

export const interruptible = condition("nothing is in flight", (move: AiMove): boolean => move.node.interruptible);

export const budgetSpent = condition("the budget is spent", (move: AiMove): boolean => {
  return exhaustedBy(move.context, move.now) !== null;
});
