import { describe, expect, test } from "bun:test";
import { emptyLiveTurn, reduceFeed } from "@agent-harness/app/feed/Reducer";

import { dayText, gapText, separatorLabel } from "@agent-harness/app/features/chat/SeparatorText";

const name = (address: string): string => address.split(":")[1] ?? address;

describe("the words of a separator", () => {
  test.each([
    ["2026-12-05", "Saturday 5 December 2026"],
    ["2027-01-02", "Saturday 2 January 2027"],
    ["not a day", "not a day"],
  ])("the day %s reads %s", (day, text) => {
    expect(dayText(day)).toBe(text);
  });

  test.each([
    [1, "next day"],
    [3, "3 days later"],
  ])("a gap of %i days reads %s", (days, text) => {
    expect(gapText(days)).toBe(text);
  });

  test.each([
    [{ kind: "settings_changed", model: { from: "p:a", to: "p:b" }, reasoning: null }, "Model changed: a to b"],
    [{ kind: "settings_changed", model: null, reasoning: { from: "xhigh", to: null } }, "Reasoning: xHigh to the model's own level"],
    [{ kind: "settings_changed", model: { from: "p:a", to: "p:b" }, reasoning: { from: "high", to: "low" } }, "Model changed: a to b · Reasoning: High to Low"],
    [{ kind: "settings_changed", model: { from: "p:a", to: "p:b" }, reasoning: null, harness: { from: "claude_code", to: "agent_harness" } }, "Harness and model changed: claude_code to agent_harness · a to b"],
    [{ kind: "settings_changed", model: null, reasoning: null, harness: { from: "claude_code", to: "agent_harness" } }, "Harness changed: claude_code to agent_harness"],
    [{ kind: "branch_changed", path: "C:/w/shop", from: "main", to: "dev" }, "Branch changed: main to dev"],
    [{ kind: "branch_changed", path: "C:/w/shop", from: null, to: "dev" }, "Branch changed: detached to dev"],
    [{ kind: "folder_added", path: "C:/w/api", branch: "main" }, "Folder added: C:/w/api (main)"],
    [{ kind: "folder_added", path: "C:/w/notes", branch: null }, "Folder added: C:/w/notes"],
    [{ kind: "day_gap", fromDay: "2026-12-02", toDay: "2026-12-05", days: 3 }, "Saturday 5 December 2026 (3 days later)"],
    [{ kind: "compacted", summaryId: "sum_1", revision: 2, turnsCovered: 4, tokensBefore: 367_500, tokensAfter: 22_100, trigger: "tokens", placement: "before" }, "Context compacted · 367.5k → 22.1k tokens"],
    [{ kind: "compacted", summaryId: "sum_1", revision: 2, turnsCovered: 4, trigger: "tokens", placement: "before" }, "Context compacted · 4 turns summarised"],
    [{ kind: "compacted", summaryId: "sum_2", revision: 1, turnsCovered: 1, trigger: "manual", placement: "after" }, "Context compacted · 1 turn summarised"],
    [{ kind: "compacted", summaryId: "sum_4", revision: 4, turnsCovered: 2, tokensBefore: 367_100, tokensAfter: 17_900, trigger: "tokens", placement: "before" }, "Context compacted · 367.1k → 17.9k tokens"],
    [{ kind: "compacted", summaryId: "sum_3", revision: 3, turnsCovered: 0, trigger: "tokens", placement: "before" }, "Context compacted · revision 3"],
    [{ kind: "compacted", summaryId: null, revision: null, turnsCovered: 0, trigger: "tokens", placement: "before" }, "Context compacted"],
  ] as const)("%o reads %s", (separator, text) => {
    expect(separatorLabel(separator as never, name)).toBe(text);
  });
});

describe("the live feed keeps the separators it knows", () => {
  test.each([
    [{ kind: "branch_changed", path: "C:/w/shop", from: "main", to: "dev" }, 1],
    [{ kind: "folder_added", path: "C:/w/api", branch: null }, 1],
    [{ kind: "compacted", summaryId: "sum_1", revision: 1, turnsCovered: 2, trigger: "tokens", placement: "before" }, 0],
    [{ kind: "compacted", summaryId: "sum_2", revision: 2, turnsCovered: 2, tokensBefore: 90_000, tokensAfter: 12_000, trigger: "tokens", placement: "during" }, 0],
    [{ kind: "compacted", summaryId: "sum_3", revision: 3, turnsCovered: 1, trigger: "manual", placement: "after" }, 1],
    [{ kind: "not_a_kind" }, 0],
  ])("%o: %i kept", (separator, kept) => {
    const state = reduceFeed(emptyLiveTurn("hi", "t1"), { e: { kind: "turn.separator", separator } } as never);
    expect(state.separators).toHaveLength(kept);
  });

  test("operation.started for compaction.context adds a running compaction, and the separator completes it in place", () => {
    let state = emptyLiveTurn("hi", "t1");
    state = reduceFeed(state, { e: { seq: 1, kind: "operation.started", operation: "compaction.context", node: "compaction", runId: "run_1", trigger: "turn" } });
    expect(state.parts).toEqual([{ kind: "compaction", node: "compaction", status: "running" }]);
    const separator = { kind: "compacted", summaryId: "sum_2", summaryMessageId: null, revision: 2, turnsCovered: 1, tokensBefore: 120_000, tokensAfter: 18_500, trigger: "tokens", placement: "during" } as const;
    state = reduceFeed(state, { e: { seq: 2, kind: "turn.separator", separator } });
    expect(state.parts).toEqual([{ kind: "compaction", node: "compaction", status: "done", separator }]);
  });

  test("operation.failed or operation.skipped for compaction.context ends the running compaction as failed", () => {
    let state = emptyLiveTurn("hi", "t1");
    state = reduceFeed(state, { e: { seq: 1, kind: "operation.started", operation: "compaction.context", node: "compaction", runId: "run_1", trigger: "turn" } });
    state = reduceFeed(state, { e: { seq: 2, kind: "operation.failed", run: { operation: "compaction.context" } } });
    expect(state.parts).toEqual([{ kind: "compaction", node: "compaction", status: "failed" }]);
  });
});
