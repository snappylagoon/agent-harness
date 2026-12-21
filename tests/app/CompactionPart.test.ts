import { describe, expect, test } from "bun:test";

import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { CompactionStatus, emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";
import type { LiveTurn } from "@agent-harness/app/feed/Reducer";
import { viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import type { TranscriptTurn } from "@agent-harness/app/feed/TurnView";
import { Placement, workOf } from "@agent-harness/app/feed/TurnWork";
import { viewOfLive } from "@agent-harness/app/feed/TurnView";
import { compactionLabel } from "@agent-harness/app/features/chat/SeparatorText";

const feed = (state: LiveTurn, seq: number, event: Record<string, unknown>): LiveTurn => reduceFeed(state, { e: { seq, ...event } } as never);
const started = { kind: "operation.started", node: "compaction", operation: OPERATIONS["summaries.session"].id, runId: "r1", trigger: "turn" };
const runOf = { operation: OPERATIONS["summaries.session"].id };
const compacted = { kind: "compacted", summaryId: "s1", summaryMessageId: "m-sum", revision: 1, turnsCovered: 2, tokensBefore: 367_100, tokensAfter: 17_900, trigger: "tokens", placement: "before" };
const message = (text: string) => ({ role: "assistant", content: [{ kind: "text", text }] });

describe("a compaction in the live feed is one part that goes from running to done", () => {
  test("started, then the separator: one part, in place among the tool and text parts", () => {
    let state = feed(emptyLiveTurn("hi", "t1"), 1, { kind: "message.appended", message: message("Looking.") });
    state = feed(state, 2, started);
    expect(state.parts.map((part) => part.kind)).toEqual(["text", "compaction"]);
    expect(state.parts[1]).toMatchObject({ status: CompactionStatus.Running });
    state = feed(state, 3, { kind: "turn.separator", separator: compacted });
    state = feed(state, 4, { kind: "message.appended", message: message("Done.") });
    expect(state.parts.map((part) => part.kind)).toEqual(["text", "compaction", "text"]);
    expect(state.parts[1]).toMatchObject({ status: CompactionStatus.Done, separator: { kind: "compacted", revision: 1 } });
    expect(state.separators).toEqual([]);
  });

  test.each([
    ["the operation fails", { kind: "operation.failed", node: "compaction", run: runOf }, CompactionStatus.Failed],
    ["the operation is skipped", { kind: "operation.skipped", node: "compaction", run: runOf }, CompactionStatus.Failed],
    ["the operation completes", { kind: "operation.completed", node: "compaction", run: runOf }, CompactionStatus.Done],
    ["another node's operation fails", { kind: "operation.failed", node: "title", run: { operation: OPERATIONS["title.generate"].id } }, CompactionStatus.Running],
    ["the turn ends while it runs", { kind: "turn.ended", state: "canceled" }, CompactionStatus.Failed],
  ])("%s: the part is %s", (_name, event, status) => {
    const state = feed(feed(emptyLiveTurn("hi", "t1"), 1, started), 2, event);
    expect(state.parts[0]).toMatchObject({ kind: "compaction", status });
  });

  test("a separator with no started event still shows, and a manual one stays after the turn", () => {
    const lone = feed(emptyLiveTurn("hi", "t1"), 1, { kind: "turn.separator", separator: compacted });
    expect(lone.parts).toEqual([expect.objectContaining({ kind: "compaction", status: CompactionStatus.Done })]);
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
  test.each([
    [{ status: CompactionStatus.Running, separator: null }, "Compacting context…"],
    [{ status: CompactionStatus.Failed, separator: null }, "Context compaction did not finish"],
    [{ status: CompactionStatus.Done, separator: null }, "Context compacted"],
  ])("%o reads %s", (part, text) => {
    expect(compactionLabel(part, (address) => address)).toBe(text);
  });
});

describe("a retry after a failed summary reuses the failed row", () => {
  test("started, failed, started again: one row, running again", () => {
    let state = feed(emptyLiveTurn("hi", "t1"), 1, started);
    state = feed(state, 2, { kind: "operation.failed", node: "compaction", run: runOf });
    state = feed(state, 3, started);
    expect(state.parts).toEqual([expect.objectContaining({ kind: "compaction", status: CompactionStatus.Running })]);
  });
});
