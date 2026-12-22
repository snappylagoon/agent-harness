import { describe, expect, test } from "bun:test";

import type { GitFile } from "@agent-harness/app/client/Git";
import {
  BranchCreatePhase, BranchCreateEventKind, GitCommitPhase, GitDialogPhase, GitFilter, GitPanelEventKind, GitPrimary, GitSection, GitViewMode, INITIAL_BRANCH_CREATE, INITIAL_GIT_PANEL_STATE,
  filterFiles, gitFailureText, primaryAction, reduceBranchCreate, reduceGitPanel, rowsOf, sectionsOf, statusLetter,
} from "@agent-harness/app/features/git/GitPanelState";
import type { GitPanelEvent, GitPanelState } from "@agent-harness/app/features/git/GitPanelState";

const file = (path: string, stagedStatus: GitFile["stagedStatus"], unstagedStatus: GitFile["unstagedStatus"]): GitFile => ({ path, stagedStatus, unstagedStatus, added: 1, removed: 0, binary: false });
const FILES = [
  file("src/index.ts", null, "modified"),
  file("src/Feature.ts", "added", null),
  file("README.md", "modified", "modified"),
  file("notes/todo.md", null, "untracked"),
];
const E = GitPanelEventKind;
const run = (...events: GitPanelEvent[]): GitPanelState => events.reduce(reduceGitPanel, INITIAL_GIT_PANEL_STATE);

describe("the commit lifecycle", () => {
  const cases: readonly (readonly [label: string, events: GitPanelEvent[], phase: string, message: string])[] = [
    ["generate then its answer fills the message", [{ kind: E.GenerateStarted, requestId: 1 }, { kind: E.Generated, requestId: 1, message: "Add it" }], GitCommitPhase.Idle, "Add it"],
    ["a stale answer is ignored", [{ kind: E.GenerateStarted, requestId: 2 }, { kind: E.Generated, requestId: 1, message: "old" }], GitCommitPhase.Generating, ""],
    ["typing cancels a generation, the late answer is stale", [{ kind: E.GenerateStarted, requestId: 1 }, { kind: E.MessageChanged, message: "mine" }, { kind: E.Generated, requestId: 1, message: "late" }], GitCommitPhase.Idle, "mine"],
    ["a failed generation keeps the message", [{ kind: E.MessageChanged, message: "mine" }, { kind: E.GenerateStarted, requestId: 1 }, { kind: E.GenerateFailed, requestId: 1, message: "no model" }], GitCommitPhase.Failed, "mine"],
    ["a commit clears the message", [{ kind: E.MessageChanged, message: "x" }, { kind: E.CommitStarted, requestId: 1 }, { kind: E.Committed, requestId: 1 }], GitCommitPhase.Idle, ""],
    ["a failed commit keeps the message", [{ kind: E.MessageChanged, message: "x" }, { kind: E.CommitStarted, requestId: 1 }, { kind: E.CommitFailed, requestId: 1, message: "nope" }], GitCommitPhase.Failed, "x"],
    ["a stale commit answer is ignored", [{ kind: E.CommitStarted, requestId: 2 }, { kind: E.Committed, requestId: 1 }], GitCommitPhase.Committing, ""],
    ["typing is refused while committing", [{ kind: E.MessageChanged, message: "x" }, { kind: E.CommitStarted, requestId: 1 }, { kind: E.MessageChanged, message: "y" }], GitCommitPhase.Committing, "x"],
    ["a second commit is refused while committing", [{ kind: E.CommitStarted, requestId: 1 }, { kind: E.CommitStarted, requestId: 2 }, { kind: E.CommitFailed, requestId: 2, message: "?" }], GitCommitPhase.Committing, ""],
    ["a commit is refused while generating", [{ kind: E.GenerateStarted, requestId: 1 }, { kind: E.CommitStarted, requestId: 2 }], GitCommitPhase.Generating, ""],
    ["a failure retries from failed", [{ kind: E.CommitStarted, requestId: 1 }, { kind: E.CommitFailed, requestId: 1, message: "n" }, { kind: E.CommitStarted, requestId: 2 }], GitCommitPhase.Committing, ""],
    ["dismissing a failure returns to idle", [{ kind: E.CommitStarted, requestId: 1 }, { kind: E.CommitFailed, requestId: 1, message: "n" }, { kind: E.FailureDismissed }], GitCommitPhase.Idle, ""],
    ["a repo change cancels a running commit", [{ kind: E.CommitStarted, requestId: 1 }, { kind: E.RepoChanged }, { kind: E.Committed, requestId: 1 }], GitCommitPhase.Idle, ""],
  ];
  test.each(cases)("%s", (_label, events, phase, message) => {
    const state = run(...events);
    expect([state.commit.phase, state.message]).toEqual([phase, message]);
  });
});

describe("the view state", () => {
  test("filter, search, mode and folders", () => {
    const state = run({ kind: E.FilterChanged, filter: GitFilter.Staged }, { kind: E.SearchChanged, query: "ignored while hidden" }, { kind: E.SearchToggled }, { kind: E.SearchChanged, query: "src" }, { kind: E.ModeChanged, mode: GitViewMode.Tree }, { kind: E.FolderToggled, key: "changes:src" });
    expect([state.filter, state.search, state.mode, [...state.collapsedFolders]]).toEqual([GitFilter.Staged, "src", GitViewMode.Tree, ["changes:src"]]);
    expect(run({ kind: E.SearchToggled }, { kind: E.SearchToggled }).search).toBeNull();
    expect(reduceGitPanel(state, { kind: E.FolderToggled, key: "changes:src" }).collapsedFolders.size).toBe(0);
    expect(run({ kind: E.SectionToggled, section: GitSection.Staged }).collapsedSections.has(GitSection.Staged)).toBe(true);
  });

  test("a repo change keeps the filter and mode but drops the rest", () => {
    const state = run({ kind: E.FilterChanged, filter: GitFilter.Untracked }, { kind: E.ModeChanged, mode: GitViewMode.Tree }, { kind: E.MessageChanged, message: "x" }, { kind: E.DiscardRequested, paths: ["a"], includeUntracked: false, label: "a" }, { kind: E.RepoChanged });
    expect([state.filter, state.mode, state.message, state.dialog.phase]).toEqual([GitFilter.Untracked, GitViewMode.Tree, "", GitDialogPhase.None]);
  });
});

describe("the confirmation dialog", () => {
  test.each([
    ["discard opens", [{ kind: E.DiscardRequested, paths: ["a"], includeUntracked: true, label: "a" }] as GitPanelEvent[], GitDialogPhase.Discard],
    ["amend opens", [{ kind: E.AmendRequested }] as GitPanelEvent[], GitDialogPhase.Amend],
    ["dismiss closes", [{ kind: E.AmendRequested }, { kind: E.DialogDismissed }] as GitPanelEvent[], GitDialogPhase.None],
    ["no dialog while committing", [{ kind: E.CommitStarted, requestId: 1 }, { kind: E.AmendRequested }] as GitPanelEvent[], GitDialogPhase.None],
  ])("%s", (_label, events, phase) => {
    expect(run(...events).dialog.phase).toBe(phase);
  });
});

describe("the helpers", () => {
  test.each([
    [GitFilter.All, ["src/index.ts", "src/Feature.ts", "README.md", "notes/todo.md"]],
    [GitFilter.Staged, ["src/Feature.ts", "README.md"]],
    [GitFilter.Unstaged, ["src/index.ts", "README.md"]],
    [GitFilter.Untracked, ["notes/todo.md"]],
  ])("filter %s", (filter, paths) => {
    expect(filterFiles(FILES, filter, null).map((one) => one.path)).toEqual(paths);
  });

  test("search matches the path without case", () => {
    expect(filterFiles(FILES, GitFilter.All, " FEATURE ").map((one) => one.path)).toEqual(["src/Feature.ts"]);
  });

  test("a file with both kinds of change is in both sections", () => {
    const { staged, changes } = sectionsOf(FILES);
    expect([staged.map((one) => one.path), changes.map((one) => one.path)]).toEqual([["src/Feature.ts", "README.md"], ["src/index.ts", "README.md", "notes/todo.md"]]);
  });

  test.each([
    [[file("a", null, "modified")], GitPrimary.StageAll],
    [[file("a", "modified", "modified")], GitPrimary.Commit],
    [[], GitPrimary.None],
  ])("the primary action of %j", (files, primary) => {
    expect(primaryAction(files)).toBe(primary);
  });

  test("status letters", () => {
    expect([statusLetter(FILES[3]!, GitSection.Changes), statusLetter(FILES[1]!, GitSection.Staged), statusLetter(FILES[1]!, GitSection.Changes)]).toEqual(["U", "A", ""]);
  });

  test("tree rows put folders first and hide the children of a collapsed folder", () => {
    const names = (collapsed: string[]) => rowsOf(FILES, GitViewMode.Tree, GitSection.Changes, new Set(collapsed)).map((row) => (row.kind === "folder" ? `${row.name}/` : row.file.path));
    expect(names([])).toEqual(["notes/", "notes/todo.md", "src/", "src/Feature.ts", "src/index.ts", "README.md"]);
    expect(names(["changes:src"])).toEqual(["notes/", "notes/todo.md", "src/", "README.md"]);
    expect(rowsOf(FILES, GitViewMode.List, GitSection.Changes, new Set())).toHaveLength(4);
  });

  test("failure texts", () => {
    expect(gitFailureText("turn_in_progress", "raw")).toContain("Wait");
    expect(gitFailureText("git_failed", "raw")).toBe("raw");
    expect(gitFailureText(null, "raw")).toBe("raw");
  });
});

describe("the create branch row", () => {
  const E2 = BranchCreateEventKind;
  test("type, submit, fail, retype", () => {
    const typed = reduceBranchCreate(INITIAL_BRANCH_CREATE, { kind: E2.NameChanged, name: " feat/x " });
    const creating = reduceBranchCreate(typed, { kind: E2.Submitted });
    expect([creating.phase, creating.name]).toEqual([BranchCreatePhase.Creating, "feat/x"]);
    expect(reduceBranchCreate(creating, { kind: E2.NameChanged, name: "other" })).toBe(creating);
    const failed = reduceBranchCreate(creating, { kind: E2.Failed, message: "bad name" });
    expect(failed).toEqual({ phase: BranchCreatePhase.Failed, name: "feat/x", message: "bad name" });
    expect(reduceBranchCreate(failed, { kind: E2.NameChanged, name: "feat/y" }).phase).toBe(BranchCreatePhase.Idle);
    expect(reduceBranchCreate(creating, { kind: E2.Created })).toBe(INITIAL_BRANCH_CREATE);
  });
  test("a blank name is not submitted and a late answer is ignored", () => {
    expect(reduceBranchCreate(INITIAL_BRANCH_CREATE, { kind: E2.Submitted })).toBe(INITIAL_BRANCH_CREATE);
    expect(reduceBranchCreate(INITIAL_BRANCH_CREATE, { kind: E2.Failed, message: "x" })).toBe(INITIAL_BRANCH_CREATE);
  });
});
