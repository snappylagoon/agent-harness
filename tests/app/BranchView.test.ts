import { describe, expect, test } from "bun:test";

import { AgentError } from "@agent-harness/client-sdk";
import { BranchEventKind, BranchViewState, INITIAL_BRANCH_VIEW, branchRows, branchSummary, branchViewReducer, truncatedMarker } from "@agent-harness/app/features/changes/BranchView";
import type { BranchEvent, BranchRepo, BranchViewModel } from "@agent-harness/app/features/changes/BranchView";
import { TASK_FOLDER_REQUIRED_TEXT, conflictMessage } from "@agent-harness/app/features/changes/Changes";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

// The Branch view of the Changes pane: the reducer's transitions, the summary text and the refusal of a restore without a task folder.

const repo = (files: BranchRepo["files"], extra: Partial<BranchRepo> = {}): BranchRepo => ({ repo: "web", branch: "feat", base: "main", files, truncated: false, omitted: 0, ...extra });
const file = (path: string, added: number | null = 1, removed: number | null = 0): BranchRepo["files"][number] => ({ path, status: "modified", added, removed });
const ready: BranchViewModel = { state: BranchViewState.Ready, requestId: 1, repos: [repo([file("a")])] };
const loading = (requestId: number): BranchViewModel => ({ state: BranchViewState.Loading, requestId });
const loaded = (requestId: number, answer: Extract<BranchEvent, { kind: "loaded" }>["answer"]): BranchEvent => ({ kind: BranchEventKind.Loaded, requestId, answer });

describe("branchViewReducer", () => {
  test.each([
    ["Loading to Ready", loading(1), loaded(1, { repos: [repo([file("a")])] }), BranchViewState.Ready],
    ["Loading to Truncated", loading(1), loaded(1, { repos: [repo([file("a")], { truncated: true, omitted: 5 })] }), BranchViewState.Truncated],
    ["Loading to Error on a failure", loading(1), { kind: BranchEventKind.Failed, requestId: 1, error: new Error("boom") }, BranchViewState.Error],
    ["Loading to Error on an off answer", loading(1), loaded(1, { off: "no_folder" }), BranchViewState.Error],
    ["Error to Loading on a refresh", { state: BranchViewState.Error, requestId: 1, message: "x" }, { kind: BranchEventKind.Refreshed, requestId: 2 }, BranchViewState.Loading],
    ["Error to Loading on a request", { state: BranchViewState.Error, requestId: 1, message: "x" }, { kind: BranchEventKind.Requested, requestId: 2 }, BranchViewState.Loading],
    ["Ready keeps its data on a refresh", ready, { kind: BranchEventKind.Refreshed, requestId: 2 }, BranchViewState.Ready],
    ["Ready to Loading on a request", ready, { kind: BranchEventKind.Requested, requestId: 2 }, BranchViewState.Loading],
  ] as const)("%s", (_name, from, event, to) => {
    expect(branchViewReducer(from, event).state).toBe(to);
  });

  test("a late answer of an older request is ignored", () => {
    const state = branchViewReducer(ready, { kind: BranchEventKind.Refreshed, requestId: 2 });
    expect(branchViewReducer(state, loaded(1, { repos: [] }))).toBe(state);
    expect(branchViewReducer(state, { kind: BranchEventKind.Failed, requestId: 1, error: new Error("late") })).toBe(state);
  });

  test("Truncated carries what the host left out, summed over the repos", () => {
    const answer = { repos: [repo([file("a")], { truncated: true, omitted: 5 }), repo([file("b")], { truncated: true, omitted: 2 })] };
    expect(branchViewReducer(INITIAL_BRANCH_VIEW, loaded(0, answer))).toMatchObject({ state: BranchViewState.Truncated, omitted: 7 });
  });

  test("an off answer is a message", () => {
    expect(branchViewReducer(loading(1), loaded(1, { off: "no_folder" }))).toMatchObject({ message: "This session has no task folder, so there is no branch to compare." });
  });
});

describe("branchSummary", () => {
  test.each([
    ["counts", repo([file("a", 200, 30), file("b", 100, 10)]), "2 files +300 -40"],
    ["one file", repo([file("a", 1, 0)]), "1 file +1 -0"],
    ["binary only", repo([file("a", null, null)]), "1 file binary"],
    ["no change", repo([]), "no changes"],
    ["truncated", repo([file("a"), file("b")], { truncated: true, omitted: 740 }), "2 of 742 files (list cut)"],
  ])("%s", (_name, input, text) => {
    expect(branchSummary(input)).toBe(text);
  });
  test("the marker and the rows", () => {
    expect(truncatedMarker(1)).toBe("1 file not shown: the list is cut.");
    expect(branchRows(repo([file("a", 3, 1)]))).toEqual([{ path: "a", status: "modified", counts: "+3 -1" }]);
  });
});

describe("a restore without a task folder", () => {
  test("is refused in words, and the conversation rewind stays possible", () => {
    const error = new AgentError({ code: AiErrorCode.TaskFolderRequired, message: "refused", status: 409 });
    expect(conflictMessage(error)).toBe(TASK_FOLDER_REQUIRED_TEXT);
    expect(TASK_FOLDER_REQUIRED_TEXT).toBe("Restoring files needs a task folder; this session works in a shared folder");
  });
});
