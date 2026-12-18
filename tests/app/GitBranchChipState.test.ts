import { describe, expect, test } from "bun:test";

import {
  GitBranchEventKind as E,
  GitBranchPhase as P,
  INITIAL_GIT_BRANCH_STATE,
  WAIT_FOR_AGENT_TEXT,
  gitBranchChipView,
  gitBranchFailureText,
  gitBranchLabel,
  newSessionBranchView,
  pickableIn,
  reduceGitBranch,
} from "@agent-harness/app/features/chat/GitBranchChipState";
import type { GitBranchEvent, GitBranchFacts, GitBranchState } from "@agent-harness/app/features/chat/GitBranchChipState";
import type { GitBranchList } from "@agent-harness/app/client/GitBranches";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

const REPO = "C:/w/shop";
const LIST: GitBranchList = {
  repos: [
    {
      path: REPO,
      current: "main",
      dirty: false,
      branches: [
        { name: "dev", current: false, checkedOutIn: null },
        { name: "hotfix", current: false, checkedOutIn: "C:/w/shop-hotfix" },
        { name: "main", current: true, checkedOutIn: null },
        { name: "feature/x", current: false, checkedOutIn: null },
      ],
    },
  ],
};

const free: GitBranchFacts = { running: false, pickable: pickableIn(LIST) };
const busy: GitBranchFacts = { ...free, running: true };
const closed = INITIAL_GIT_BRANCH_STATE;
const open = (query = ""): GitBranchState => ({ phase: P.Open, query });
const switching = (requestId = 1): GitBranchState => ({ phase: P.Switching, query: "d", repo: REPO, branch: "dev", requestId });
const failed: GitBranchState = { phase: P.Failed, query: "d", message: "no" };
const pick = (branch: string, requestId = 1): GitBranchEvent => ({ kind: E.Picked, repo: REPO, branch, requestId });

describe("the git branch state machine", () => {
  test.each([
    ["opens", closed, { kind: E.Opened }, free, open()],
    ["ignores a query while closed", closed, { kind: E.QueryChanged, query: "x" }, free, closed],
    ["ignores a pick while closed", closed, pick("dev"), free, closed],
    ["opens again as a no-op", open("a"), { kind: E.Opened }, free, open("a")],
    ["takes a query", open(), { kind: E.QueryChanged, query: "de" }, free, open("de")],
    ["closes", open("a"), { kind: E.Closed }, free, closed],
    ["picks a free branch", open("d"), pick("dev"), free, switching()],
    ["ignores a pick of the current branch", open(), pick("main"), free, open()],
    ["ignores a pick of a branch another worktree holds", open(), pick("hotfix"), free, open()],
    ["ignores a pick of an unknown branch", open(), pick("gone"), free, open()],
    ["ignores a pick while a turn runs", open(), pick("dev"), busy, open()],
    ["ignores a second pick while switching", switching(1), pick("feature/x", 2), free, switching(1)],
    ["stays switching on close", switching(), { kind: E.Closed }, free, switching()],
    ["stays switching on a query", switching(), { kind: E.QueryChanged, query: "q" }, free, switching()],
    ["closes when the switch ends", switching(3), { kind: E.Switched, requestId: 3 }, free, closed],
    ["ignores a stale end", switching(3), { kind: E.Switched, requestId: 2 }, free, switching(3)],
    ["ignores an end when not switching", open(), { kind: E.Switched, requestId: 1 }, free, open()],
    ["fails with the message", switching(3), { kind: E.SwitchFailed, requestId: 3, message: "no" }, free, { phase: P.Failed, query: "d", message: "no" }],
    ["ignores a stale failure", switching(3), { kind: E.SwitchFailed, requestId: 1, message: "no" }, free, switching(3)],
    ["picks again after a failure", failed, pick("dev", 4), free, switching(4)],
    ["goes back to open on a query after a failure", failed, { kind: E.QueryChanged, query: "m" }, free, open("m")],
    ["closes after a failure", failed, { kind: E.Closed }, free, closed],
  ] as const)("%s", (_name, state, event, facts, expected) => {
    expect(reduceGitBranch(state as GitBranchState, event as GitBranchEvent, facts)).toEqual(expected);
  });
});

describe("the git branch chip view", () => {
  const view = (state: GitBranchState = closed, running = false) => gitBranchChipView(LIST, state, running);

  test.each([
    ["no answer yet", undefined],
    ["no repo", { repos: [] }],
  ] as const)("is hidden: %s", (_name, list) => {
    expect(gitBranchChipView(list, closed, false)).toBeNull();
  });

  test.each([
    [{ repos: [LIST.repos[0]!] }, "main"],
    [{ repos: [{ ...LIST.repos[0]!, current: null }] }, "Detached"],
    [{ repos: [LIST.repos[0]!, { ...LIST.repos[0]!, path: "C:/w/api", current: "dev" }, { ...LIST.repos[0]!, path: "C:/w/web" }] }, "main +2"],
  ] as const)("labels %#: %s", (list, label) => {
    expect(gitBranchLabel(list.repos)).toBe(label);
  });

  test.each([
    ["", ["main", "dev", "feature/x", "hotfix"]],
    ["DE", ["dev"]],
    ["zzz", []],
  ])("the query %p lists %p, current first and the taken one last", (query, names) => {
    expect(view(query === "" ? closed : open(query))!.repos[0]!.rows.map((row) => row.name)).toEqual(names);
  });

  test.each([
    ["idle", false, closed, null, false],
    ["a turn runs", true, closed, WAIT_FOR_AGENT_TEXT, true],
  ] as const)("%s: info %p, free rows off %p", (_name, running, state, info, off) => {
    const shown = view(state, running)!;
    expect(shown.info).toBe(info);
    expect(shown.repos[0]!.rows.find((row) => row.name === "dev")!.disabled).toBe(off);
  });

  test("a branch another worktree holds is off and says where", () => {
    const row = view()!.repos[0]!.rows.find((one) => one.name === "hotfix")!;
    expect([row.disabled, row.reason]).toEqual([true, "Checked out in C:/w/shop-hotfix"]);
  });

  test.each([
    [{ ...switching(), query: "" }, true, "dev"],
    [open(), false, null],
  ] as const)("marks the row being switched: %#", (state, all, name) => {
    const rows = view(state)!.repos[0]!.rows;
    expect(rows.filter((row) => row.switching).map((row) => row.name)).toEqual(name === null ? [] : [name]);
    expect(rows.find((row) => row.name === "feature/x")!.disabled).toBe(all);
  });

  test("a failure shows its message", () => {
    expect(view(failed)!.error).toBe("no");
  });
});

describe("what a refused switch says", () => {
  test.each([
    [AiErrorCode.BranchNotFound, "That branch no longer exists."],
    [AiErrorCode.BranchCheckedOutElsewhere, "Another worktree has that branch checked out."],
    [AiErrorCode.WorkingTreeDirty, "Commit or stash your changes before switching branches."],
    [AiErrorCode.SwitchBusy, WAIT_FOR_AGENT_TEXT],
    ["other", "host text"],
    [null, "host text"],
  ])("%p reads %p", (code, text) => {
    expect(gitBranchFailureText(code, "host text")).toBe(code === "other" || code === null ? "host text" : text);
  });
});

describe("the chip of a session not started yet", () => {
  test.each([
    ["no repo", [], null],
    ["a repo with no known branch", [{ name: "a", branch: null }], null],
    ["one repo", [{ name: "a", branch: "main" }], "main"],
    ["two repos: the first and a count", [{ name: "a", branch: "main" }, { name: "b", branch: "dev" }], "main +1"],
    ["an unknown branch is left out", [{ name: "a", branch: null }, { name: "b", branch: "dev" }], "dev"],
  ])("%s", (_name, repos, label) => {
    expect(newSessionBranchView(repos)?.label ?? null).toBe(label);
  });
});
