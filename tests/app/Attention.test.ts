import { describe, expect, test } from "bun:test";

import { attentionOf, blockedCount, coalesceNotice, markSeenAllowed, nextBlocked, shouldNotice, stateOf, windowTitle } from "@agent-harness/app/features/attention/Attention";
import type { AttentionState } from "@agent-harness/app/features/attention/Attention";

const ask = (sessionId: string, askId: string, title = askId) => ({ sessionId, askId, title });

describe("attentionOf and blockedCount", () => {
  test.each([
    ["none", [], [], 0],
    ["one ask", [ask("a", "1")], ["a"], 1],
    ["oldest session first", [ask("b", "1"), ask("a", "2")], ["b", "a"], 2],
    ["two asks of one session count once", [ask("a", "1"), ask("a", "2")], ["a"], 1],
  ])("%s", (_name, items, order, count) => {
    expect(attentionOf(items).order).toEqual(order);
    expect(blockedCount(items)).toBe(count);
  });

  test("asks per session and the oldest ask", () => {
    expect(attentionOf([ask("a", "1"), ask("a", "2")]).bySession.get("a")).toEqual({ asks: 2, firstAskId: "1" });
  });
});

describe("nextBlocked", () => {
  test.each([
    ["none wait", [], "a", null],
    ["no focus: the first", ["a", "b"], null, "a"],
    ["next after the focused one", ["a", "b", "c"], "a", "b"],
    ["wraps round", ["a", "b"], "b", "a"],
    ["the focused one is not blocked: the first", ["a", "b"], "z", "a"],
    ["the only one is the focused one", ["a"], "a", "a"],
  ])("%s", (_name, order, focused, expected) => {
    expect(nextBlocked(order, focused)).toBe(expected);
  });
});

describe("windowTitle", () => {
  test.each([
    ["Agent Harness", 0, "Agent Harness"],
    ["Agent Harness", 3, "(3) Agent Harness"],
    ["Agent Harness (demo)", 1, "(1) Agent Harness (demo)"],
  ])("%s with %d", (base, count, expected) => {
    expect(windowTitle(base, count)).toBe(expected);
  });
});

describe("markSeenAllowed", () => {
  test.each([
    [true, true, true, true],
    [false, true, true, false],
    [true, false, true, false],
    [true, true, false, false],
  ])("pane %p window %p visible %p -> %p", (paneFocused, windowFocused, visible, expected) => {
    expect(markSeenAllowed({ paneFocused, windowFocused, visible })).toBe(expected);
  });
});

describe("stateOf", () => {
  test.each([
    [{ blocked: true, working: true }, "needs_you"],
    [{ blocked: false, working: true, doneUnseen: true }, "working"],
    [{ blocked: false, doneUnseen: true }, "done_unseen"],
    [{ blocked: false }, null],
  ])("%j", (flags, expected) => {
    expect(stateOf(flags)).toBe(expected as AttentionState | null);
  });
});

describe("shouldNotice", () => {
  test.each([
    [true, true, false],
    [false, true, true],
    [true, false, true],
    [false, false, true],
  ])("window focused %p, focused pane %p -> %p", (windowFocused, sessionIsFocusedPane, expected) => {
    expect(shouldNotice({ windowFocused, sessionIsFocusedPane })).toBe(expected);
  });
});

describe("coalesceNotice", () => {
  test.each([
    ["no asks", [], [], [], null],
    ["one ask: its text", [ask("a", "1", "Run ls?")], [], ["1"], "Run ls?"],
    ["several: a count", [ask("a", "1"), ask("b", "2")], [], ["1", "2"], "2 agents need you"],
    ["an ask noticed before is dropped", [ask("a", "1"), ask("b", "2", "Edit?")], ["1"], ["2"], "Edit?"],
    ["all noticed: nothing", [ask("a", "1")], ["1"], [], null],
    ["a repeated ask counts once", [ask("a", "1"), ask("a", "1")], [], ["1"], "1"],
  ])("%s", (_name, asks, noticed, fresh, title) => {
    expect(coalesceNotice(asks, new Set(noticed))).toEqual({ fresh, title });
  });
});
