import { describe, expect, test } from "bun:test";

import { RailLabel, activeIndexOf, activeIndexesOf, plainOf, railMarksOf, sampleOf, tickCapacityOf } from "@agent-harness/app/features/chat/MessageRail";
import type { RailMark } from "@agent-harness/app/features/chat/MessageRail";
import type { AssignmentResult, ToolView } from "@agent-harness/app/feed/Reducer";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import type { TurnView } from "@agent-harness/app/feed/TurnView";


const tool = (callId: string): ToolView => ({ callId, toolUseId: callId, name: "lookup", input: {}, status: "succeeded", output: "ok", isError: false, askId: undefined, access: undefined, decidedBy: undefined, reason: undefined });
const view = (change: Partial<TurnView> = {}): TurnView => ({
  turnId: "t1",
  state: TurnStage.FinalAnswer,
  live: false,
  userText: "How does it work?",
  userMessages: [{ messageId: null, text: "How does it work?", attachments: [] }],
  attachments: [],
  trigger: null,
  jobId: null,
  assignmentResults: [],
  parts: [{ kind: "text", text: "It works." }],
  tools: {},
  streaming: "",
  reasoning: "",
  error: null,
  retrying: null,
  usage: null,
  model: null,
  answerMessageId: "m1",
  userMessageId: "u1",
  separators: [],
  ...change,
});
const markOf = (change: Partial<TurnView>): RailMark => railMarksOf([view(change)])[0]!;
const resultOf = (session: string): AssignmentResult => ({ session_id: session, job_id: `job-${session}`, call_id: null, status: "done", issue: null, summary: "Done", text: "Done" });

describe("the mark of a turn", () => {
  test.each([
    { refs: ["builder"], expected: "Builder result" },
    { refs: ["reviewer"], expected: "Reviewer result" },
    { refs: ["qa_reviewer"], expected: "Qa reviewer result" },
    { refs: ["builder", "reviewer"], expected: "Builder result · Reviewer result" },
    { refs: ["builder", "builder"], expected: "Builder result" },
    { refs: [""], expected: RailLabel.SubAgent },
  ])("delegate refs $refs produce $expected", ({ refs, expected }) => {
    const results = refs.map((_, at) => resultOf(`child-${at}`));
    const agents = new Map(refs.map((ref, at) => [`child-${at}`, ref]));
    expect(railMarksOf([view({ userText: "", userMessages: [], trigger: "job_result", assignmentResults: results })], agents)[0]?.title).toBe(expected);
  });

  test("late agent metadata refreshes the cached title and stable roles reuse the mark", () => {
    const one = view({ userText: "", userMessages: [], trigger: "job_result", assignmentResults: [resultOf("child")] });
    expect(railMarksOf([one])[0]?.title).toBe(RailLabel.SubAgent);
    const builder = railMarksOf([one], new Map([["child", "builder"]]))[0];
    expect(builder?.title).toBe("Builder result");
    expect(railMarksOf([one], new Map([["child", "builder"]]))[0]).toBe(builder);
    expect(railMarksOf([one], new Map([["child", "reviewer"]]))[0]?.title).toBe("Reviewer result");
  });

  test("a turn started by a background tool job result names the tool", () => {
    const toolJob: AssignmentResult = { session_id: null, tool: "bash", job_id: "j1", call_id: "c1", status: "done", issue: null, summary: "ok", text: "ok" };
    expect(railMarksOf([view({ userText: "", userMessages: [], trigger: "job_result", assignmentResults: [toolJob] })])[0]?.title).toBe("Background bash finished");
  });

  const rows: readonly (readonly [string, Partial<TurnView>, Partial<RailMark>])[] = [
    ["title is the first non-empty line of what the person said", { userText: "\n\n  First line \nsecond" }, { title: "First line" }],
    ["a turn with only attachments is Attachment", { userText: "", userMessages: [{ messageId: null, text: "", attachments: [{ fileId: "f", name: "a.png", mediaType: "image/png" }] }] }, { title: RailLabel.Attachment }],
    ["a turn a subagent's result started has its own label", { userText: "", userMessages: [], trigger: "job_result" }, { title: RailLabel.SubAgent }],
    ["nothing typed and nothing attached is Message", { userText: "", userMessages: [] }, { title: RailLabel.Message }],
    ["the preview is the final message as plain text", { parts: [{ kind: "text", text: "## Done\n\nSee [the doc](http://x) and **bold** `code`." }] }, { preview: "Done See the doc and bold code.", hasFinal: true }],
    ["the preview is the last text, not a step's text", { parts: [{ kind: "text", text: "Looking." }, { kind: "tool", callId: "c" }, { kind: "text", text: "All done." }], tools: { c: tool("c") } }, { preview: "All done.", hasFinal: true }],
    ["a turn that ended on a step has no final message", { parts: [{ kind: "text", text: "Looking." }, { kind: "tool", callId: "c" }], tools: { c: tool("c") } }, { preview: "", hasFinal: false }],
    ["a turn with no text has an empty preview", { parts: [] }, { preview: "", hasFinal: false }],
    ["a live turn with no final message yet says Working", { live: true, state: TurnStage.Running, parts: [] }, { preview: RailLabel.Working, hasFinal: false }],
  ];
  test.each(rows)("%s", (_name, change, expected) => {
    expect(markOf(change)).toMatchObject(expected);
  });

  test("one mark per turn, in order, with the turn ids", () => {
    const marks = railMarksOf([view({ turnId: "a" }), view({ turnId: "b", userText: "", userMessages: [], trigger: "job_result" }), view({ turnId: "c" })]);
    expect(marks.map((mark) => mark.turnId)).toEqual(["a", "b", "c"]);
  });

  test("a view that did not change gives the same mark", () => {
    const one = view();
    expect(railMarksOf([one])[0]).toBe(railMarksOf([one])[0]!);
  });
});

describe("plain text of markdown", () => {
  test.each([
    ["```ts\nconst a = 1;\n```\nafter", "const a = 1; after"],
    ["- one\n- two\n1. three", "one two three"],
    ["> quote\n\n![alt](u.png) text", "quote alt text"],
    ["| a | b |\n|---|---|\n| 1 | 2 |", "a b 1 2"],
  ])("%j", (markdown, plain) => {
    expect(plainOf(markdown)).toBe(plain);
  });

  test("a long text is cut with an ellipsis", () => {
    expect(plainOf("word ".repeat(200)).endsWith("…")).toBe(true);
  });
});

describe("which marks are drawn", () => {
  test.each([
    [0, 3],
    [100, 6],
    [704, 44],
    [2000, 127],
  ])("a pane of %ipx fits %i ticks (70%% of it at an 11px pitch, 3 at least)", (height, ticks) => {
    expect(tickCapacityOf(height)).toBe(ticks);
  });

  test.each([
    [5, 8, []],
    [64, 20, []],
    [180, 20, [90]],
    [64, 8, [30, 31, 32]],
    [500, 44, [250, 251]],
  ])("%i marks in %i ticks keep both ends and every kept index %j", (count, capacity, keep) => {
    const drawn = sampleOf(count, capacity, keep);
    expect(drawn[0]).toBe(0);
    expect(drawn[drawn.length - 1]).toBe(count - 1);
    for (const index of keep) expect(drawn).toContain(index);
    expect(drawn).toEqual([...new Set(drawn)].sort((a, b) => a - b));
    expect(drawn.length).toBeLessThanOrEqual(Math.max(capacity, keep.length + 2));
    if (count > capacity && keep.length === 0) expect(drawn).toHaveLength(capacity);
  });

  test("a mark that is out of range is ignored", () => {
    expect(sampleOf(30, 6, [-1, 99])).toHaveLength(6);
  });
});

describe("the active marks", () => {
  const marks = ["a", "b", "c", "d"].map((turnId): RailMark => ({ turnId, title: turnId, preview: "", hasFinal: false }));
  test.each([
    ["one turn in view", ["b"], false, [1]],
    ["two turns in view light two ticks", ["b", "c"], false, [1, 2]],
    ["the end of the chat adds the last turn", ["c"], true, [2, 3]],
    ["the last turn already in view is not doubled", ["c", "d"], true, [2, 3]],
    ["nothing in view yet is the first", [], false, [0]],
    ["a turn that is not a mark is skipped", ["x", "c"], false, [2]],
  ])("%s", (_name, visible, atEnd, expected) => {
    expect(activeIndexesOf(marks, visible, atEnd, (turnId) => turnId)).toEqual(expected);
  });

  test.each([
    ["a regenerated turn", "c", "branch:1"],
    ["the first message of a new chat", "a", "first-slot:ref"],
  ])("%s is matched by the id its row carries", (_name, renamed, rowId) => {
    const messageIdOf = (turnId: string) => (turnId === renamed ? rowId : turnId);
    expect(activeIndexesOf(marks, [rowId], false, messageIdOf)).toEqual([marks.findIndex((mark) => mark.turnId === renamed)]);
  });

  test("the first active mark is where the keyboard enters", () => {
    expect(activeIndexOf(marks, ["b", "c"], false, (turnId) => turnId)).toBe(1);
  });

  test("no marks, no active", () => {
    expect(activeIndexesOf([], ["a"], true, (turnId) => turnId)).toEqual([]);
    expect(activeIndexOf([], ["a"], true, (turnId) => turnId)).toBe(-1);
  });
});
