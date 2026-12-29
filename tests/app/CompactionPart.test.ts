import { describe, expect, test } from "bun:test";

import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { PartStatus, emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import type { CompactionPart, LiveTurn, Part } from "@agent-harness/app/feed/Reducer";
import { viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import type { TranscriptTurn } from "@agent-harness/app/feed/TurnView";
import { Placement, workOf } from "@agent-harness/app/feed/TurnWork";
import { viewOfLive } from "@agent-harness/app/feed/TurnView";
import { compactionLabel } from "@agent-harness/app/features/chat/SeparatorText";

const feed = (state: LiveTurn, seq: number, event: Record<string, unknown>): LiveTurn => reduceFeed(state, { e: { seq, ...event } } as never);
const started = { kind: "operation.started", node: "compaction", operation: OPERATIONS["compaction.context"].id, runId: "r1", trigger: "turn" };
const runOf = { operation: OPERATIONS["compaction.context"].id };
const compacted = { kind: "compacted", summaryId: "s1", summaryMessageId: "m-sum", revision: 1, turnsCovered: 2, tokensBefore: 367_100, tokensAfter: 17_900, trigger: "tokens", placement: "before" };
const message = (text: string) => ({ role: "assistant", content: [{ kind: "text", text }] });

describe("a compaction in the live feed is one part that goes from running to done", () => {
  test("started, then the separator: one part, in place among the tool and text parts", () => {
    let state = feed(emptyLiveTurn("hi", "t1"), 1, { kind: "message.appended", message: message("Looking.") });
    state = feed(state, 2, started);
    expect(state.parts.map((part) => part.kind)).toEqual(["text", "compaction"]);
    expect(state.parts[1]).toMatchObject({ status: PartStatus.Running });
    state = feed(state, 3, { kind: "turn.separator", separator: compacted });
    state = feed(state, 4, { kind: "message.appended", message: message("Done.") });
    expect(state.parts.map((part) => part.kind)).toEqual(["text", "compaction", "text"]);
    expect(state.parts[1]).toMatchObject({ status: PartStatus.Done, separator: { kind: "compacted", revision: 1 } });
    expect(state.separators).toEqual([]);
  });

  test.each([
    ["the operation fails", { kind: "operation.failed", node: "compaction", run: runOf }, PartStatus.Failed],
    ["the operation is skipped", { kind: "operation.skipped", node: "compaction", run: runOf }, PartStatus.Failed],
    ["the operation completes", { kind: "operation.completed", node: "compaction", run: runOf }, PartStatus.Done],
    ["another node's operation fails", { kind: "operation.failed", node: "title", run: { operation: OPERATIONS["title.generate"].id } }, PartStatus.Running],
    ["the turn ends while it runs", { kind: "turn.ended", state: "canceled" }, PartStatus.Failed],
  ])("%s: the part is %s", (_name, event, status) => {
    const state = feed(feed(emptyLiveTurn("hi", "t1"), 1, started), 2, event);
    expect(state.parts[0]).toMatchObject({ kind: "compaction", status });
  });

  test("a separator with no started event still shows, and a manual one stays after the turn", () => {
    const lone = feed(emptyLiveTurn("hi", "t1"), 1, { kind: "turn.separator", separator: compacted });
    expect(lone.parts).toEqual([expect.objectContaining({ kind: "compaction", status: PartStatus.Done })]);
    const manual = feed(emptyLiveTurn("hi", "t1"), 1, { kind: "turn.separator", separator: { ...compacted, trigger: "manual", placement: "after" } });
    expect([manual.parts, manual.separators.length]).toEqual([[], 1]);
  });

  test("a compaction stays outside the work drawer, so a closed drawer keeps it where it happened", () => {
    const state = feed(feed(emptyLiveTurn("hi", "t1"), 1, { kind: "message.appended", message: message("Looking.") }), 2, started);
    expect(workOf(viewOfLive(state, "t1")).placements).toEqual([Placement.Final, Placement.Outside]);
  });
});

describe("a stored turn puts the compaction where the summary message sits", () => {
  const stored = (separators: unknown[]): TranscriptTurn =>
    ({
      turn: { id: "t1", state: "final_answer" },
      messages: [
        { id: "m-user", sequence: 0, message: { role: "user", content: [{ kind: "text", text: "go" }] } },
        { id: "m-a1", sequence: 1, message: message("first") },
        { id: "m-sum", sequence: 2, message: { role: "user", content: [{ kind: "text", text: "Summary of the earlier conversation" }] } },
        { id: "m-step", sequence: 3, message: { role: "step", content: [{ kind: "extension", type: "summarized", summaryMessageId: "m-sum", covers: [] }] } },
        { id: "m-a2", sequence: 4, message: message("second") },
      ],
      toolCalls: [],
      separators,
    }) as unknown as TranscriptTurn;

  test("the part sits between the messages around it, and the separator leaves the top list", () => {
    const view = viewOfTranscript(stored([compacted]));
    expect(view.parts.map((part) => part.kind)).toEqual(["text", "compaction", "text"]);
    expect(view.separators).toEqual([]);
  });

  test("a separator with no anchor in the turn stays in the top list", () => {
    const view = viewOfTranscript(stored([{ ...compacted, summaryMessageId: null }]));
    expect(view.parts.map((part) => part.kind)).toEqual(["text", "text"]);
    expect(view.separators).toHaveLength(1);
  });
});

describe("the words of a compaction row", () => {
  test.each<[CompactionPart, string]>([
    [{ kind: "compaction", node: null, status: PartStatus.Running }, "Compacting context"],
    [{ kind: "compaction", node: null, status: PartStatus.Failed }, "Context compaction did not finish"],
    [{ kind: "compaction", node: null, status: PartStatus.Done }, "Context compacted"],
  ])("%o reads %s", (part, text) => {
    expect(compactionLabel(part, (address) => address)).toBe(text);
  });
});

describe("a failed summary says why", () => {
  const record = { kind: "message.appended", message: { role: "step", content: [{ kind: "extension", type: "summary_failed", node: "compaction", code: "rate_limited", message: "try later" }] } };

  test.each<[string, Record<string, unknown>[]]>([
    ["after the failed operation", [started, { kind: "operation.failed", node: "compaction", run: runOf }, record]],
    ["while the row still runs", [started, record]],
    ["with no row yet", [record]],
  ])("%s: one failed row with the reason", (_name, events) => {
    const state = events.reduce<LiveTurn>((at, event, index) => feed(at, index + 1, event), emptyLiveTurn("hi", "t1"));
    expect(state.parts).toMatchObject([{ kind: "compaction", status: PartStatus.Failed, error: { code: "rate_limited", message: "try later" } }]);
  });

  test.each([
    [{ code: "rate_limited", message: "try later" }, "Context compaction did not finish: try later"],
    [{ code: "rate_limited", message: "" }, "Context compaction did not finish: rate_limited"],
  ])("%o reads %s", (error, text) => {
    expect(compactionLabel({ kind: "compaction", node: null, status: PartStatus.Failed, error }, (address) => address)).toBe(text);
  });
});

describe("a retry after a failed summary reuses the failed row", () => {
  test("started, failed, started again: one row, running again", () => {
    let state = feed(emptyLiveTurn("hi", "t1"), 1, started);
    state = feed(state, 2, { kind: "operation.failed", node: "compaction", run: runOf });
    state = feed(state, 3, started);
    expect(state.parts).toEqual([expect.objectContaining({ kind: "compaction", status: PartStatus.Running })]);
  });
});

describe("a stored turn shows each kind of compaction record", () => {
  const checkpoint = { kind: "compacted", summaryId: "c1", summaryMessageId: null, revision: 2, turnsCovered: 3, tokensBefore: 90_000, tokensAfter: 12_000, trigger: "tokens", placement: "during" };
  const shrunk = { ...checkpoint, summaryId: null, revision: null, turnsCovered: 0, tokensBefore: 50_000, tokensAfter: 40_000 };
  const turn = (record: Record<string, unknown>, separators: unknown[]): TranscriptTurn =>
    ({
      turn: { id: "t1", state: "final_answer" },
      messages: [
        { id: "m-user", sequence: 0, message: { role: "user", content: [{ kind: "text", text: "go" }] } },
        ...(record["type"] === "summarized" ? [{ id: "m-sum", sequence: 1, message: { role: "user", content: [{ kind: "text", text: "Summary body" }] } }] : []),
        { id: "m-step", sequence: 2, message: { role: "step", content: [{ kind: "extension", ...record }] } },
        { id: "m-a", sequence: 3, message: message("answer") },
      ],
      toolCalls: [],
      separators,
    }) as unknown as TranscriptTurn;

  test.each<[string, Record<string, unknown>, unknown[], Part["kind"][], string]>([
    ["AiSummarized", { type: "summarized", summaryMessageId: "m-sum", covers: [] }, [compacted], ["compaction", "text"], "Context compacted \u00b7 367.1k \u2192 17.9k tokens"],
    ["AiContextCompacted applying a checkpoint", { type: "context_compacted", node: "compaction", activeSummaryId: "c1", covers: ["x"], tokensBefore: 90_000, tokensAfter: 12_000, shrunkToolUseIds: [] }, [checkpoint], ["compaction", "text"], "Context compacted \u00b7 90k \u2192 12k tokens"],
    ["AiContextCompacted with only shrunk tool ids", { type: "context_compacted", node: "compaction", activeSummaryId: null, covers: [], tokensBefore: 50_000, tokensAfter: 40_000, shrunkToolUseIds: ["u1"] }, [shrunk], ["compaction", "text"], "Context compacted \u00b7 50k \u2192 40k tokens"],
  ])("%s", (_name, record, separators, kinds, label) => {
    const view = viewOfTranscript(turn(record, separators));
    const compaction = view.parts.find((part) => part.kind === "compaction");
    expect(view.parts.map((part) => part.kind)).toEqual(kinds);
    expect(compaction).toBeDefined();
    expect(compactionLabel(compaction as never, (address) => address)).toBe(label);
  });
});

describe("a settled turn keeps the work sections between its compactions", () => {
  const during = (tokensBefore: number, tokensAfter: number) => ({ kind: "compacted", summaryId: null, summaryMessageId: null, revision: null, turnsCovered: 0, tokensBefore, tokensAfter, trigger: "tokens", placement: "during" });
  const squeezed = (id: string, tokensBefore: number, tokensAfter: number, at: string) => ({ id, sequence: 0, createdAt: at, message: { role: "step", content: [{ kind: "extension", type: "context_compacted", node: "compaction", activeSummaryId: null, covers: [], tokensBefore, tokensAfter, shrunkToolUseIds: [] }] } });
  const said = (id: string, text: string, at: string) => ({ id, sequence: 0, createdAt: at, message: message(text) });
  const stored = (state: string, messages: unknown[], separators: unknown[]): TranscriptTurn =>
    ({ turn: { id: "t1", state, startedAt: "2026-01-01T00:00:00Z", endedAt: "2026-01-01T06:00:00Z" }, messages: [{ id: "u", sequence: 0, createdAt: "2026-01-01T00:00:00Z", message: { role: "user", content: [{ kind: "text", text: "go" }] } }, ...messages], toolCalls: [], separators }) as unknown as TranscriptTurn;

  test.each([["final_answer"], ["canceled"], ["failed"], ["timed_out"], ["exhausted"]])("%s: work, compaction, work, compaction, work stay in that order", (state) => {
    const view = viewOfTranscript(stored(state, [
      said("a1", "one", "2026-01-01T01:00:00Z"),
      squeezed("s1", 120_000, 20_000, "2026-01-01T02:00:00Z"),
      said("a2", "two", "2026-01-01T03:00:00Z"),
      squeezed("s2", 121_000, 19_000, "2026-01-01T04:00:00Z"),
      said("a3", "three", "2026-01-01T05:00:00Z"),
    ], [during(121_000, 19_000), during(120_000, 20_000)]));
    expect(view.parts.map((part) => part.kind)).toEqual(["text", "compaction", "text", "compaction", "text"]);
    expect(view.parts.flatMap((part) => (part.kind === "compaction" && part.status === "done" ? [part.separator?.kind === "compacted" ? part.separator.tokensBefore : null] : []))).toEqual([120_000, 121_000]);
    expect(view.partTimes).toEqual([Date.parse("2026-01-01T01:00:00Z"), Date.parse("2026-01-01T02:00:00Z"), Date.parse("2026-01-01T03:00:00Z"), Date.parse("2026-01-01T04:00:00Z"), Date.parse("2026-01-01T05:00:00Z")]);
  });

  test("a compaction record with no matching separator adds no row, and an unmatched separator still lands before the final text", () => {
    const view = viewOfTranscript(stored("canceled", [said("a1", "one", "2026-01-01T01:00:00Z")], [during(7, 3)]));
    expect(view.parts.map((part) => part.kind)).toEqual(["compaction", "text"]);
    expect(view.partTimes).toEqual([null, Date.parse("2026-01-01T01:00:00Z")]);
  });

  // The shape the host writes for a summarising compaction: the summary is a user message, a `summarized` step follows it, and the turn's separator has no summary message id.
  const summarised = (n: number, at: string) => [
    { id: `sum${n}`, sequence: 0, createdAt: at, message: { role: "user", content: [{ kind: "text", text: "Summary of the earlier conversation (the messages before this point are left out; this stands in for them):\n\nGoal" }] } },
    { id: `rec${n}`, sequence: 0, createdAt: at, message: { role: "step", content: [{ kind: "extension", type: "summarized", node: "summaries.session", summaryMessageId: `sum${n}`, covers: [] }] } },
  ];
  const steered = (id: string, text: string, at: string) => ({ id, sequence: 0, createdAt: at, message: { role: "user", content: [{ kind: "text", text }] } });
  const summary = (revision: number) => ({ kind: "compacted", summaryId: `id${revision}`, summaryMessageId: null, revision, turnsCovered: 1, tokensBefore: 120_000, tokensAfter: 10_000 + revision, trigger: "tokens", placement: "during" });

  test.each([["final_answer"], ["canceled"], ["failed"], ["timed_out"], ["exhausted"]])("%s: summarising compactions with no anchor id stay where they happened", (state) => {
    const view = viewOfTranscript(stored(state, [
      said("a1", "one", "2026-01-01T01:00:00Z"),
      ...summarised(1, "2026-01-01T02:00:00Z"),
      said("a2", "two", "2026-01-01T03:00:00Z"),
      ...summarised(2, "2026-01-01T04:00:00Z"),
      said("a3", "three", "2026-01-01T05:00:00Z"),
    ], [summary(2), summary(3)]));
    expect(view.parts.map((part) => part.kind)).toEqual(["text", "compaction", "text", "compaction", "text"]);
    expect(view.parts.flatMap((part) => (part.kind === "compaction" && part.status === "done" && part.separator?.kind === "compacted" ? [part.separator.revision] : []))).toEqual([2, 3]);
  });

  test("a steer message between two compactions keeps its own place and splits the work again", () => {
    const view = viewOfTranscript(stored("final_answer", [
      said("a1", "one", "2026-01-01T01:00:00Z"),
      ...summarised(1, "2026-01-01T02:00:00Z"),
      steered("steer", "also do this", "2026-01-01T03:00:00Z"),
      said("a2", "two", "2026-01-01T04:00:00Z"),
      ...summarised(2, "2026-01-01T05:00:00Z"),
      said("a3", "three", "2026-01-01T06:00:00Z"),
    ], [summary(2), summary(3)]));
    expect(view.parts.map((part) => part.kind)).toEqual(["text", "compaction", "user", "text", "compaction", "text"]);
  });

  test("a stage 1 record and a summarising record in one turn each take their own separator", () => {
    const view = viewOfTranscript(stored("final_answer", [
      said("a1", "one", "2026-01-01T01:00:00Z"),
      squeezed("s1", 120_000, 20_000, "2026-01-01T02:00:00Z"),
      said("a2", "two", "2026-01-01T03:00:00Z"),
      ...summarised(1, "2026-01-01T04:00:00Z"),
      said("a3", "three", "2026-01-01T05:00:00Z"),
    ], [during(120_000, 20_000), summary(2)]));
    expect(view.parts.map((part) => part.kind)).toEqual(["text", "compaction", "text", "compaction", "text"]);
    expect(view.parts.flatMap((part) => (part.kind === "compaction" && part.status === "done" && part.separator?.kind === "compacted" ? [part.separator.revision] : []))).toEqual([null, 2]);
  });
});

test("native compaction progress becomes one separator with the first post-compaction size", () => {
  let state = feed(emptyLiveTurn("hi", "t1"), 1, { kind: "runtime.updated", update: { kind: "compacting" } });
  expect(state.parts).toMatchObject([{ kind: "compaction", status: PartStatus.Running }]);
  state = feed(state, 2, { kind: "turn.separator", separator: { ...compacted, placement: "during", summaryId: null, tokensAfter: null } });
  state = feed(state, 3, { kind: "runtime.updated", update: { kind: "compacted" } });
  for (const used of [79630, 80449]) state = feed(state, used, { kind: "runtime.updated", update: { kind: "usage", used } });
  expect(state.parts).toMatchObject([{ status: PartStatus.Done, separator: { tokensBefore: 367100, tokensAfter: 79630 } }]);
  expect(state.loopActivity).toBeNull();
});

test("a harness compaction that fails ends the running row as failed", () => {
  const runtime = (state: LiveTurn, seq: number, kind: string) => feed(state, seq, { kind: "runtime.updated", update: { kind } });
  const state = runtime(runtime(emptyLiveTurn("hi", "t1"), 1, "compacting"), 2, "compaction_failed");
  expect(state.parts).toMatchObject([{ kind: "compaction", status: PartStatus.Failed }]);
  expect(state.loopActivity).toBeNull();
});
