import { describe, expect, test } from "bun:test";

import { AI_LOOP_BUDGET_DEFAULTS } from "../../packages/agent/src/records/Context";
import { LIMIT_FIELDS, getIn, limitOf, mergeDicts, parseLimit, sameDoc, setIn, stepsHint, widensAutoApprove, withLimit } from "@agent-harness/app/features/settings/TypeSettings";
import type { LimitState } from "@agent-harness/app/features/settings/TypeSettings";

// The pure part of the session types editor.

const field = (key: string) => LIMIT_FIELDS.find((one) => one.key === key)!;

describe("the limits shown", () => {
  test("their defaults and their nullability are the engine's (AI_LOOP_BUDGET_DEFAULTS and the budget schema)", () => {
    for (const one of LIMIT_FIELDS) {
      expect({ key: one.key, fallback: one.fallback }).toEqual({ key: one.key, fallback: AI_LOOP_BUDGET_DEFAULTS[one.key] });
    }
    // every limit can be unlimited, and none starts with a number: a limit is what a person or an agent file sets
    expect(LIMIT_FIELDS.filter((one) => !one.nullable || one.fallback !== null)).toEqual([]);
  });

  // [text typed, limit, what it means]
  const typed: [string, string, LimitState | string][] = [
    ["", "maxSteps", { kind: "default" }],
    ["25", "maxSteps", { kind: "value", value: 25 }],
    ["0", "maxSteps", "Steps must be more than 0"],
    ["-1", "maxSteps", "Steps must be more than 0"],
    ["1.5", "maxSteps", "Steps must be a whole number"],
    ["lots", "maxSteps", "Steps must be a number"],
    ["0.5", "maxSeconds", { kind: "value", value: 0.5 }],
    ["2.5", "maxCostUsd", { kind: "value", value: 2.5 }],
  ];
  test.each(typed)("typing %p into %s", (text, key, expected) => {
    const parsed = parseLimit(field(key), text);
    if (typeof expected === "string") {
      expect(parsed).toEqual({ ok: false, error: expected });
    } else {
      expect(parsed).toEqual({ ok: true, state: expected });
    }
  });
});

describe("the document", () => {
  test("a limit is read as default, no limit or a number, and written back the same way", () => {
    expect(limitOf({}, "maxSteps")).toEqual({ kind: "default" });
    expect(limitOf({ agent: { budget: { maxSteps: null } } }, "maxSteps")).toEqual({ kind: "none" });
    expect(limitOf({ agent: { budget: { maxSteps: 9 } } }, "maxSteps")).toEqual({ kind: "value", value: 9 });
    expect(withLimit({}, "maxSteps", { kind: "none" })).toEqual({ agent: { budget: { maxSteps: null } } });
    expect(withLimit({ agent: { budget: { maxSteps: 9 } }, feedback: { collect: true } }, "maxSteps", { kind: "default" })).toEqual({ feedback: { collect: true } });
  });

  test("setIn changes nothing in place, keeps what it does not know, and drops a group it empties", () => {
    const before = { agent: { budget: { maxSteps: 3 }, extra: { kept: true } }, other: 1 };
    const after = setIn(before, "agent.budget.maxSteps", undefined);
    expect(after).toEqual({ agent: { extra: { kept: true } }, other: 1 });
    expect(before.agent.budget.maxSteps).toBe(3);
    expect(getIn(after, "agent.extra.kept")).toBe(true);
  });
});

describe("the hint of a turn that ran out of steps", () => {
  const cases: [string, string, string | null, string | null][] = [
    ["exhausted", "Out of steps: 10 of 10 used. Raise max_steps, or ask for less at once.", "chat", "Change the limit in Settings > Sessions > chat > Limits."],
    ["exhausted", "Out of steps: 10 of 10 used. Raise max_steps, or ask for less at once.", null, "Change the limit in Settings > Sessions > (the type of this session) > Limits."],
    ["exhausted", "Out of tokens: 1 of 1 used.", "chat", null],
    ["failed", "Out of steps: 10 of 10 used.", "chat", null],
  ];
  test.each(cases)("%s: %s (%s)", (state, message, type, hint) => {
    expect(stepsHint(state, message, type)).toBe(hint);
  });
});

describe("a session's layer over its type's", () => {
  test.each([
    ["a value of the layer wins, the rest is kept", { agent: { budget: { maxSteps: 5, maxSeconds: 60 } } }, { agent: { budget: { maxSteps: 30 } } }, { agent: { budget: { maxSteps: 30, maxSeconds: 60 } } }],
    ["a null is a value: no limit", { agent: { budget: { maxSteps: 5 } } }, { agent: { budget: { maxSteps: null } } }, { agent: { budget: { maxSteps: null } } }],
    ["a list is replaced, not joined", { agent: { tools: { enabled: ["a", "b"] } } }, { agent: { tools: { enabled: ["c"] } } }, { agent: { tools: { enabled: ["c"] } } }],
  ])("mergeDicts: %s", (_name, base, over, expected) => {
    expect(mergeDicts(base, over)).toEqual(expected);
  });

  test.each([
    ["the same level", "read", "read", false],
    ["a more careful level", "write", "read", false],
    ["a wider level", "read", "write", true],
    ["anything over the default (ask)", undefined, "read", true],
    ["asking for more care than the default", undefined, "", false],
  ])("widensAutoApprove: %s", (_name, inherited, value, widens) => {
    expect(widensAutoApprove(inherited, value)).toBe(widens);
  });

  test("sameDoc ignores the order of keys and nothing else", () => {
    expect(sameDoc({ a: { b: 1, c: [1, 2] }, d: null }, { d: null, a: { c: [1, 2], b: 1 } })).toBe(true);
    expect(sameDoc({ a: { b: 1 } }, { a: { b: 2 } })).toBe(false);
    expect(sameDoc({ a: null }, {})).toBe(false);
  });
});
