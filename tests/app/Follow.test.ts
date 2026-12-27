import { describe, expect, test } from "bun:test";

import { shownLive } from "@agent-harness/app/features/chat/CatchUp";
import { followReducer } from "@agent-harness/app/features/chat/useFollow";
import { emptyLiveTurn } from "@agent-harness/app/feed/Reducer";
import { FeedKind } from "@agent-harness/app/feed/Kinds";


const running = { turnId: "t1", timelineId: null, live: emptyLiveTurn("hello", "t1"), shown: shownLive, error: null };

const staleLine = { e: { seq: 1, kind: FeedKind.modelDelta, delta: { kind: "text", text: "old" } } };
test.each([
  { type: "line", turnId: "old", line: staleLine },
  { type: "lines", turnId: "old", lines: [staleLine] },
] as const)("a stale $type batch cannot change the current follow", (action) => {
  expect(followReducer(running, action)).toBe(running);
});

describe("followReducer, a failed feed", () => {
  test("clears the live view, keeps the turn id (no second follow) and the message", () => {
    expect(followReducer(running, { type: "failed", turnId: "t1", message: "dropped" })).toEqual({ turnId: "t1", timelineId: null, live: null, shown: shownLive, error: "dropped" });
  });

  test("of another turn changes nothing", () => {
    expect(followReducer(running, { type: "failed", turnId: "t2", message: "dropped" })).toBe(running);
  });

  test("a new follow starts again with no error", () => {
    const failed = followReducer(running, { type: "failed", turnId: "t1", message: "dropped" });
    expect(followReducer(failed, { type: "begin", turnId: "t2", timelineId: null, userText: "again" })).toMatchObject({ turnId: "t2", error: null });
  });
});

describe("followReducer, the timeline of the followed turn", () => {
  test("a follow of a turn on a timeline remembers that timeline", () => {
    expect(followReducer(running, { type: "begin", turnId: "t2", userText: "again", timelineId: "tl2" })).toMatchObject({ turnId: "t2", timelineId: "tl2" });
  });
});

test("resuming an exact snapshot ignores a repeated delta and accepts the next one", () => {
  const snapshot = followReducer(running, { type: "line", turnId: "t1", line: staleLine }).live!;
  const resumed = followReducer(running, { type: "begin", turnId: "t1", timelineId: null, userText: "hello", resume: snapshot });
  expect(resumed.live).toBe(snapshot);
  const next = followReducer(resumed, { type: "lines", turnId: "t1", lines: [staleLine, { e: { ...staleLine.e, seq: 2 } }] });
  expect(next.live?.lastSeq).toBe(2);
  const unrelated = followReducer(running, { type: "begin", turnId: "t2", timelineId: null, userText: "other", resume: snapshot });
  expect(unrelated.live?.lastSeq).toBe(0);
});
