import { describe, expect, test } from "bun:test";

import { ratchetProblems } from "./Ratchet";
import { sourceFiles } from "./SourceScan";


/**
 * A unit holds the one database connection. A model call can take many seconds, so a job that makes it inside
 * `inUnit(...)` starves every other caller: `LeaseTimeoutError ... held by "host.facts"` (the facts job did, until
 * it was split into gather, call and store). A background job gathers in one short unit, calls the model with no unit
 * held and stores in a second one (`runSessionOperationApart`, `runCheckpointJob`, `runFactsJob`).
 */
const MODEL_CALL = /\b(?:runOperation|runAfterTurn|runAfterTurnApart|runSessionOperation|extractFactsApart|generateTitleApart)\(|\.compact\(/;

/** The text of the call that starts at the `(` at `open`, up to its matching `)`. */
export function callText(code: string, open: number): string {
  let depth = 0;
  for (let at = open; at < code.length; at++) {
    const char = code[at]!;
    if (char === "(") {
      depth++;
    } else if (char === ")" && --depth === 0) {
      return code.slice(open, at + 1);
    }
  }
  return code.slice(open);
}

/** The `inUnit(...)` calls in `code` whose body makes a model call. */
export function modelCallsInUnit(code: string): number {
  let found = 0;
  for (const match of code.matchAll(/\binUnit\(/g)) {
    if (MODEL_CALL.test(callText(code, match.index + match[0].length - 1))) {
      found++;
    }
  }
  return found;
}

describe("callText and modelCallsInUnit", () => {
  test.each([
    ["a plain read", "await inUnit(async (env) => await env.uow.turns.get(id));", 0],
    ["a model call inside", "await inUnit(async (env) => { return await runOperation(a, b, c); });", 1],
    ["the model call after the unit", "const x = await inUnit((env) => read(env)); await runOperation(a);", 0],
    ["a compact inside", "await inUnit(async (env) => agent.compact(context, {}));", 1],
    ["two units, one with a call", "inUnit((e) => get(e)); inUnit((e) => runAfterTurn(e));", 1],
  ] as const)("%s", (_label, code, expected) => {
    expect(modelCallsInUnit(code)).toBe(expected);
  });
});

test("no job makes a model call inside a unit: the exceptions only shrink", () => {
  const found: Record<string, number> = {};
  for (const file of sourceFiles()) {
    const count = modelCallsInUnit(file.code);
    if (count > 0) {
      found[file.path] = count;
    }
  }
  expect(ratchetProblems("modelCallInUnit", found)).toEqual([]);
});
