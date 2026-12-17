import { describe, expect, test } from "bun:test";

import { MAX_REACTION_DEPTH, PluginReactionDeliveryEventKind as K, PluginReactionDeliveryState as S, canReact, evaluateReactionFilter, nextDepth, parseReactionBinding, reduceDelivery } from "@agent-harness/core";
import type { PluginReactionDelivery, PluginReactionDeliveryEvent } from "@agent-harness/core";

// Reactions (docs/PLUGIN_DATA.md): the delivery state machine, the loop guard, the filter and the binding validator.

const POLICY = { max_attempts: 3, backoff_seconds: [10, 60] };
const d = (state: PluginReactionDelivery["state"], attempts: number, next: number | null = null): PluginReactionDelivery => ({ state, attempts, next_attempt_at: next, last_error: null });
const fail: PluginReactionDeliveryEvent = { kind: K.AttemptFailed, error: "boom", now: 1000 };

describe("reduceDelivery", () => {
  const cases: readonly [string, PluginReactionDelivery, PluginReactionDeliveryEvent, Partial<PluginReactionDelivery>][] = [
    ["pending + success", d(S.Pending, 0), { kind: K.AttemptSucceeded }, { state: S.Delivered, attempts: 1 }],
    ["pending + 1st failure", d(S.Pending, 0), fail, { state: S.Pending, attempts: 1, next_attempt_at: 11_000, last_error: "boom" }],
    ["pending + 2nd failure (last step repeats)", d(S.Pending, 1), fail, { state: S.Pending, attempts: 2, next_attempt_at: 61_000 }],
    ["pending + failure at max", d(S.Pending, 2), fail, { state: S.Dead, attempts: 3, next_attempt_at: null }],
    ["dead + retry", d(S.Dead, 3), { kind: K.RetryRequested, now: 5 }, { state: S.Pending, attempts: 0, next_attempt_at: 5 }],
    ["pending + retry (stale)", d(S.Pending, 1, 9), { kind: K.RetryRequested, now: 5 }, { state: S.Pending, attempts: 1, next_attempt_at: 9 }],
    ["delivered + failure (stale)", d(S.Delivered, 1), fail, { state: S.Delivered, attempts: 1 }],
    ["delivered + retry (stale)", d(S.Delivered, 1), { kind: K.RetryRequested, now: 5 }, { state: S.Delivered }],
    ["dead + success (stale)", d(S.Dead, 3), { kind: K.AttemptSucceeded }, { state: S.Dead, attempts: 3 }],
  ];
  test.each(cases)("%s", (_name, from, event, expected) => {
    expect(reduceDelivery(from, event, POLICY)).toMatchObject(expected);
  });
});

describe("the loop guard", () => {
  test.each([[0, true], [MAX_REACTION_DEPTH - 1, true], [MAX_REACTION_DEPTH, false]])("depth %d: canReact %p", (depth, allowed) => {
    expect(canReact({ depth })).toBe(allowed);
    expect(nextDepth({ depth })).toBe(depth + 1);
  });
});

describe("evaluateReactionFilter", () => {
  const event = { before: { status: "open", n: 1 }, after: { status: "done", n: 5 }, changed: ["status", "n"] };
  const cases: readonly [string, unknown, boolean][] = [
    ["no filter", null, true],
    ["eq on the after image", { field: "status", op: "eq", value: "done" }, true],
    ["the before image by prefix", { field: "before.status", op: "eq", value: "open" }, true],
    ["gt", { field: "n", op: "gt", value: 5 }, false],
    ["changed membership", { field: "changed", op: "eq", value: "status" }, true],
    ["not + or", { not: { or: [{ field: "status", op: "eq", value: "x" }, { field: "n", op: "in", value: [2, 3] }] } }, true],
  ];
  test.each(cases)("%s", (_name, filter, expected) => {
    expect(evaluateReactionFilter(filter as never, event)).toBe(expected);
  });
});

describe("parseReactionBinding", () => {
  const base = { plugin: "notes", collection: "note", ops: ["create"] };
  const wake = { kind: "agent_wake", session_id: "s1", template: "look", tools: [], access: "read" };
  const cases: readonly [string, unknown, string | null][] = [
    ["a webhook", { ...base, action: { kind: "webhook", url: "https://x.test/h", secret_ref: "r" } }, null],
    ["a wake with an empty tool list", { ...base, action: wake }, null],
    ["a wake without tools", { ...base, action: { ...wake, tools: undefined } }, "action.tools"],
    ["a wake without access", { ...base, action: { ...wake, access: undefined } }, "action.access"],
    ["no ops", { ...base, ops: [], action: wake }, "ops"],
    ["a bad filter op", { ...base, action: wake, filter: { field: "a", op: "like", value: 1 } }, "filter"],
  ];
  test.each(cases)("%s", (_name, raw, errorPath) => {
    const parsed = parseReactionBinding(raw);
    if (errorPath === null) expect(parsed.ok).toBe(true);
    else expect(parsed.ok ? [] : parsed.errors.map((error) => error.path)).toContain(errorPath);
  });
});
