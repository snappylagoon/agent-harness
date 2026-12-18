import { describe, expect, test } from "bun:test";

import { followReducer } from "@agent-harness/app/features/chat/useFollow";
import { emptyLiveTurn } from "@agent-harness/app/feed/Reducer";
import { FeedKind } from "@agent-harness/app/feed/Kinds";

// The live view of a followed turn: a feed that failed clears it (the stored turn is shown instead) and says why; one behaviour per row.

const running = { turnId: "t1", live: emptyLiveTurn("hello", "t1"), error: null };

const staleLine = { e: { seq: 1, kind: FeedKind.modelDelta, delta: { kind: "text", text: "old" } } };
test.each([
  { type: "line", turnId: "old", line: staleLine },
  { type: "lines", turnId: "old", lines: [staleLine] },
] as const)("a stale $type batch cannot change the current follow", (action) => {
  expect(followReducer(running, action)).toBe(running);
});

describe("followReducer, a failed feed", () => {
  test("clears the live view, keeps the turn id (no second follow) and the message", () => {
    expect(followReducer(running, { type: "failed", turnId: "t1", message: "dropped" })).toEqual({ turnId: "t1", live: null, error: "dropped" });
  });

  test("of another turn changes nothing", () => {
    expect(followReducer(running, { type: "failed", turnId: "t2", message: "dropped" })).toBe(running);
  });

  test("a new follow starts again with no error", () => {
    const failed = followReducer(running, { type: "failed", turnId: "t1", message: "dropped" });
    expect(followReducer(failed, { type: "begin", turnId: "t2", userText: "again" })).toMatchObject({ turnId: "t2", error: null });
  });
});
