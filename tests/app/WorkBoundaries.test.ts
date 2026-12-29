import { expect, test } from "bun:test";
import { AiMessageSource, WORK_BOUNDARY_EXTENSION } from "@agent-harness/protocol/TranscriptMessages";
import { expandWorkBoundaries, withoutCapturedProgress } from "@agent-harness/app/feed/WorkBoundaries";
import { assistantRuns } from "@agent-harness/app/feed/AssistantContent";
import { asDict } from "@agent-harness/app/lib/Json";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import { FeedKind } from "@agent-harness/app/feed/Kinds";
import { viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import type { TranscriptTurn } from "@agent-harness/app/feed/TurnView";

const assistant = (id: string, text: string) => ({ id, role: "assistant", content: [{ kind: "text", text }] });
const user = { id: "steer", role: "user", content: [{ kind: "text", text: "Change." }] };
const marker = { id: "marker", sequence: 1, message: { role: "step", content: [{ kind: "extension", type: WORK_BOUNDARY_EXTENSION, message: user, progress: assistant("model", "Before.") }] } };
const messages = [marker, { id: "model", sequence: 2, message: assistant("model", "Before.After.") }, { id: "steer", sequence: 3, message: user }];

test("duplicate boundary delivery keeps one steer and one copy of progress", () => {
  const shown = expandWorkBoundaries([marker, ...messages]);
  expect(shown.filter((one) => one.message.role === "user")).toHaveLength(1);
  expect(shown.filter((one) => one.message.role === "assistant").map((one) => asDict(one.message.content[0]).text)).toEqual(["Before.", "After."]);
});

test("an older boundary trims the model message on a newer page without replaying older work", () => {
  const shown = expandWorkBoundaries(messages, 2);
  expect(shown.filter((one) => one.message.role === "assistant").map((one) => asDict(one.message.content[0]).text)).toEqual(["After."]);
  expect(shown.filter((one) => one.message.role === "user")).toHaveLength(1);
});

test("a model retry keeps its output even when it repeats the earlier model's words", () => {
  expect(withoutCapturedProgress(assistant("retry", "Before.After."), [assistant("model", "Before.")])).toEqual(assistant("retry", "Before.After."));
});

test("adjacent text stays together without moving thoughts or tools across text", () => {
  const runs = assistantRuns({ content: [{ kind: "text", text: "a" }, { kind: "text", text: "b" }, { kind: "tool_use", toolUseId: "u" }, { kind: "reasoning", text: "r" }, { kind: "text", text: "c" }] });
  expect(runs.map((one) => (one.content as { kind: string }[]).map((part) => part.kind))).toEqual([["text", "text"], ["tool_use"], ["reasoning"], ["text"]]);
});

test("two steers within one buffered message preserve both boundaries and all three text segments", () => {
  const secondUser = { ...user, id: "steer-2" };
  const second = { id: "marker-2", sequence: 2, message: { role: "step", content: [{ kind: "extension", type: WORK_BOUNDARY_EXTENSION, message: secondUser, progress: assistant("model", "During.") }] } };
  const input = [marker, second, { id: "model", sequence: 3, message: assistant("model", "Before.During.After.") }, { id: "steer", sequence: 4, message: user }, { id: "steer-2", sequence: 5, message: secondUser }];
  const shown = expandWorkBoundaries(input).filter((one) => one.message.role !== "step");
  expect(shown.map((one) => one.message.role)).toEqual(["assistant", "user", "assistant", "user", "assistant"]);
  expect(shown.filter((one) => one.message.role === "assistant").map((one) => asDict(one.message.content[0]).text)).toEqual(["Before.", "During.", "After."]);
});

test("a captured tool start that never completed settles as failed when canceled, live and after reload", () => {
  const progress = { id: "model", role: "assistant", content: [{ kind: "tool_use", toolUseId: "u", name: "bash", input: {} }] };
  const record = { role: "step", content: [{ kind: "extension", type: WORK_BOUNDARY_EXTENSION, message: user, progress }] };
  const live = reduceFeed(reduceFeed({ ...emptyLiveTurn("start", "t"), userSeen: true }, { e: { kind: FeedKind.messageAppended, seq: 1, message: record } }), { e: { kind: FeedKind.feedEnd, seq: 2, state: "canceled" } });
  expect(live.tools.u).toMatchObject({ status: "failed", isError: true });
  const saved = viewOfTranscript({ turn: { id: "t", state: "canceled" }, messages: [{ id: "opening", sequence: 0, message: { role: "user", content: [{ kind: "text", text: "start" }] } }, { id: "boundary", sequence: 1, message: record }], toolCalls: [], separators: [] } as unknown as TranscriptTurn);
  expect(saved.tools.u).toMatchObject({ status: "failed", isError: true });
});

test.each(["boundary", "native"])("a %s steer without the opener in the feed stays inline", (source) => {
  const event = source === "boundary" ? { message: marker.message } : { message: user, producedBy: AiMessageSource.Steer };
  const live = reduceFeed(emptyLiveTurn("Original request", "t"), { e: { kind: FeedKind.messageAppended, seq: 1, ...event } });
  expect(live.userText).toBe("Original request");
  expect(live.userMessages.map((one) => one.text)).toEqual(["Original request", "Change."]);
  expect(live.parts[live.parts.length - 1]?.kind).toBe("user");
});
