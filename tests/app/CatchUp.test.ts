import { describe, expect, test } from "bun:test";

import { ShownKind } from "@agent-harness/app/features/chat/CatchUp";
import type { StoredBaseline } from "@agent-harness/app/features/chat/CatchUp";
import { followReducer } from "@agent-harness/app/features/chat/useFollow";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import type { FeedLine, Part, ToolStatus, ToolView } from "@agent-harness/app/feed/Reducer";

const tool = (status: ToolStatus, callId = "c1"): ToolView => ({ callId, toolUseId: "u1", name: "bash", input: {}, status, output: null, isError: false });
const text: Part = { kind: "text", text: "first" };
/** A stored turn with one reply and, with a status, one tool call; its cursor is seq 3. */
const baseline = (status?: ToolStatus, parts: readonly Part[] = [text]): StoredBaseline => ({
  cursor: 3,
  view: { parts: status === undefined ? parts : [...parts, { kind: "tool" as const, callId: "u1" }], tools: status === undefined ? {} : { u1: tool(status, "u1") } },
});

const line = (seq: number, kind: string, fields: Record<string, unknown> = {}): FeedLine => ({ e: { seq, kind, ...fields } });
const said = (seq: number) => line(seq, FeedKind.messageAppended, { message: { role: "assistant", content: [{ kind: "text", text: "first" }] } });
const delta = (seq: number) => line(seq, FeedKind.modelDelta, { delta: { kind: "text", text: "half" } });
const call = { callId: "c1", toolUseId: "u1", name: "bash", input: {} };
const requested = (seq: number) => line(seq, FeedKind.toolCallsRequested, { calls: [call] });
const approval = (seq: number) => line(seq, FeedKind.toolApprovalRequested, { call, askId: "approve:u1" });
const result = (seq: number) => line(seq, FeedKind.toolResult, { call: { ...call, state: "succeeded" } });

const replay = (stored: ReturnType<typeof baseline>, lines: readonly FeedLine[]) =>
  followReducer(
    followReducer({ turnId: null, timelineId: null, live: null, shown: { kind: ShownKind.Live }, error: null }, { type: "begin", turnId: "t1", timelineId: null, userText: "go", baseline: stored }),
    { type: "lines", turnId: "t1", lines },
  );

const { Stored, Live } = ShownKind;

describe("opening a turn that is not over", () => {
  test.each([
    ["the replay is short of the cursor", baseline(), [delta(1)], Stored],
    ["the replay reaches the cursor", baseline(), [said(3)], Live],
    ["half a reply past the cursor, the stored reply not replayed", baseline(), [delta(4)], Stored],
    ["the content is newer than the cursor", baseline(undefined, [text, text]), [said(3)], Stored],
    ["the newer content is replayed", baseline(undefined, [text, text]), [said(3), said(4)], Live],
    ["a tool status is behind", baseline("succeeded"), [said(1), requested(3)], Stored],
    ["a tool status caught up", baseline("succeeded"), [said(1), requested(2), result(3)], Live],
    ["a stored approval is replayed", baseline("awaiting_approval"), [said(1), approval(3)], Live],
    ["an approval the replay already passed", baseline("succeeded", [text, text]), [approval(4)], Stored],
    ["an approval the stored turn does not show", baseline(undefined, [text, text]), [approval(4)], Live],
    ["a feed gap", baseline(), [line(1, FeedKind.feedGap)], Live],
    ["the feed ended short: the refresh replaces the stored turn", baseline(undefined, [text, text]), [line(3, FeedKind.feedEnd, { state: "awaiting_approval" })], Stored],
    ["nothing is stored yet", baseline(undefined, []), [], Live],
  ] as const)("%s", (_name, stored, lines, shown) => {
    expect(replay(stored, lines).shown.kind).toBe(shown);
  });

  test("the hold is released by its own turn only", () => {
    const held = replay(baseline(), [delta(1)]);
    expect(followReducer(held, { type: "release", turnId: "old" })).toBe(held);
    expect(followReducer(held, { type: "release", turnId: "t1" }).shown.kind).toBe(Live);
  });
});

test.each([
  ["another reply", "newest", Stored],
  ["the same reply", "first", Live],
] as const)("a partial stored turn, its newest text being %s than the replay's", (_name, newest, shown) => {
  const whole = baseline(undefined, [{ kind: "text", text: newest }]);
  expect(replay({ ...whole, view: { ...whole.view, older: 9 } } as ReturnType<typeof baseline>, [said(3)]).shown.kind).toBe(shown);
});
