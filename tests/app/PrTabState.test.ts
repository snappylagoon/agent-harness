import { describe, expect, test } from "bun:test";

import type { GitPr, GitPrCheck, GitPrThread } from "@agent-harness/app/client/PullRequests";
import {
  BranchPhase, ComposerPhase, CreatePhase, INITIAL_PR_TAB_STATE, MergeBlock, MergePhase, PrFilter, PrTabEventKind, ReplyPhase,
  addressThreadPrompt, canUpdateBranch, failingChecksOf, failingChecksText, filterCount, fixChecksPrompt, groupThreads, mergeGate, prNeedsAttention,
  reducePrTab, replyDraft, threadsOfFilter, unavailableText,
} from "@agent-harness/app/features/git/PrTabState";
import type { PrTabEvent, PrTabState } from "@agent-harness/app/features/git/PrTabState";

const E = PrTabEventKind;
const run = (...events: PrTabEvent[]): PrTabState => events.reduce(reducePrTab, INITIAL_PR_TAB_STATE);

const pr = (over: Partial<GitPr> = {}): GitPr => ({
  number: 7, title: "Add search", url: "https://x.example/pull/7", state: "OPEN", author: "me", headRef: "feat", baseRef: "main", updatedAt: "2026-12-21T10:00:00Z",
  linkedIssues: [], mergeable: "MERGEABLE", mergeStateStatus: "CLEAN", reviewDecision: null,
  counts: { passing: 1, failing: 0, pending: 0, unresolvedThreads: 0, totalComments: 0, humanComments: 0, botComments: 0 }, ...over,
});
const comment = (id: string, isBot: boolean) => ({ id, author: isBot ? "bot" : "ana", isBot, body: `body ${id}`, createdAt: "", updatedAt: "", reactions: [] });
const thread = (id: string, kind: GitPrThread["kind"], isResolved: boolean, bot = false, extra: Partial<GitPrThread> = {}): GitPrThread =>
  ({ id, kind, isResolved, isOutdated: false, comments: [comment(`${id}-c`, bot)], ...extra });
const THREADS = [thread("a", "review", false, false, { path: "src/a.ts", line: 3 }), thread("b", "review", true), thread("c", "issue", false, true), thread("d", "issue", false)];

describe("the comment composer", () => {
  const cases: readonly (readonly [label: string, events: PrTabEvent[], phase: (typeof ComposerPhase)[keyof typeof ComposerPhase], draft: string])[] = [
    ["opens empty", [{ kind: E.ComposerOpened }], ComposerPhase.Editing, ""],
    ["keeps the draft while sending", [{ kind: E.ComposerOpened }, { kind: E.ComposerChanged, draft: "hi" }, { kind: E.ComposerSent }], ComposerPhase.Sending, "hi"],
    ["closes when sent", [{ kind: E.ComposerOpened }, { kind: E.ComposerSent }, { kind: E.ComposerDone }], ComposerPhase.Closed, ""],
    ["a failure keeps the draft", [{ kind: E.ComposerOpened }, { kind: E.ComposerChanged, draft: "hi" }, { kind: E.ComposerSent }, { kind: E.ComposerFailed, message: "no" }], ComposerPhase.Failed, "hi"],
    ["typing after a failure edits again", [{ kind: E.ComposerOpened }, { kind: E.ComposerSent }, { kind: E.ComposerFailed, message: "no" }, { kind: E.ComposerChanged, draft: "x" }], ComposerPhase.Editing, "x"],
    ["typing and closing are refused while sending", [{ kind: E.ComposerOpened }, { kind: E.ComposerSent }, { kind: E.ComposerChanged, draft: "late" }, { kind: E.ComposerClosed }], ComposerPhase.Sending, ""],
    ["a stale answer with no composer is ignored", [{ kind: E.ComposerDone }], ComposerPhase.Closed, ""],
  ];
  test.each(cases)("%s", (_label, events, phase, draft) => {
    const { composer } = run(...events);
    expect(composer.phase).toBe(phase);
    if (composer.phase !== ComposerPhase.Closed) expect(composer.draft).toBe(draft);
  });
});

describe("a thread reply", () => {
  test("drafts are kept per thread and cleared only when that reply is sent", () => {
    const state = run({ kind: E.ReplyChanged, threadId: "a", draft: "one" }, { kind: E.ReplyChanged, threadId: "b", draft: "two" }, { kind: E.ReplySent, threadId: "b" }, { kind: E.ReplyDone, threadId: "b" });
    expect([state.reply.phase, replyDraft(state, "a"), replyDraft(state, "b")]).toEqual([ReplyPhase.None, "one", ""]);
  });
  test("a failure keeps the draft and a late answer of another thread is ignored", () => {
    const state = run({ kind: E.ReplyChanged, threadId: "a", draft: "one" }, { kind: E.ReplySent, threadId: "a" }, { kind: E.ReplyDone, threadId: "z" }, { kind: E.ReplyFailed, threadId: "a", message: "no" });
    expect([state.reply.phase, replyDraft(state, "a")]).toEqual([ReplyPhase.Failed, "one"]);
  });
});

describe("the create form", () => {
  const edit = (change: Extract<PrTabEvent, { kind: typeof E.CreateEdited }>["change"]): PrTabEvent => ({ kind: E.CreateEdited, change });
  test("a failure keeps the form, an edit clears the failure, success resets it", () => {
    const failed = run(edit({ title: "T", asDraft: true }), { kind: E.CreateSubmitted }, { kind: E.CreateFailed, message: "no" });
    expect([failed.create.phase, failed.createForm.title, failed.createForm.asDraft]).toEqual([CreatePhase.Failed, "T", true]);
    expect(reducePrTab(failed, edit({ body: "b" })).create.phase).toBe(CreatePhase.Editing);
    expect(run(edit({ title: "T" }), { kind: E.CreateSubmitted }, { kind: E.CreateDone }).createForm).toEqual(INITIAL_PR_TAB_STATE.createForm);
  });
  test("edits and a second submit are refused while submitting", () => {
    const state = run(edit({ title: "T" }), { kind: E.CreateSubmitted }, edit({ title: "late" }), { kind: E.CreateSubmitted });
    expect([state.create.phase, state.createForm.title]).toEqual([CreatePhase.Submitting, "T"]);
  });
});

describe("the merge dialog and the branch update", () => {
  const cases: readonly (readonly [label: string, events: PrTabEvent[], phase: (typeof MergePhase)[keyof typeof MergePhase]])[] = [
    ["a request asks for confirmation", [{ kind: E.MergeRequested }], MergePhase.Confirming],
    ["a confirmation merges", [{ kind: E.MergeRequested }, { kind: E.MergeConfirmed }], MergePhase.Merging],
    ["success closes it", [{ kind: E.MergeRequested }, { kind: E.MergeConfirmed }, { kind: E.MergeDone }], MergePhase.Closed],
    ["failure shows the message and a retry merges again", [{ kind: E.MergeRequested }, { kind: E.MergeConfirmed }, { kind: E.MergeFailed, message: "no" }, { kind: E.MergeConfirmed }], MergePhase.Merging],
    ["dismiss is refused while merging", [{ kind: E.MergeRequested }, { kind: E.MergeConfirmed }, { kind: E.MergeDismissed }], MergePhase.Merging],
    ["a confirmation without a request is ignored", [{ kind: E.MergeConfirmed }], MergePhase.Closed],
  ];
  test.each(cases)("%s", (_label, events, phase) => expect(run(...events).merge.phase).toBe(phase));
  test("the method is chosen and the branch update has a pending and a failed phase", () => {
    expect(run({ kind: E.MethodChanged, method: "squash" }).method).toBe("squash");
    expect(run({ kind: E.UpdateBranchStarted }).branch.phase).toBe(BranchPhase.Pending);
    expect(run({ kind: E.UpdateBranchStarted }, { kind: E.UpdateBranchFailed, message: "no" }).branch.phase).toBe(BranchPhase.Failed);
    expect(run({ kind: E.UpdateBranchDone }).branch.phase).toBe(BranchPhase.Idle);
  });
  test("another repo resets everything", () => {
    expect(run({ kind: E.FilterChanged, filter: PrFilter.Bots }, { kind: E.MergeRequested }, { kind: E.NoticeShown, message: "no" }, { kind: E.RepoChanged })).toEqual(INITIAL_PR_TAB_STATE);
    expect(run({ kind: E.NoticeShown, message: "no" }, { kind: E.NoticeDismissed }).notice).toBeNull();
  });
});

describe("the comments", () => {
  test("counts and filters by author kind", () => {
    expect([PrFilter.All, PrFilter.Humans, PrFilter.Bots].map((one) => filterCount(THREADS, one))).toEqual([4, 3, 1]);
    expect(threadsOfFilter(THREADS, PrFilter.Bots).map((one) => one.id)).toEqual(["c"]);
  });
  test("groups into needs review, conversation and resolved", () => {
    const groups = groupThreads(THREADS);
    expect([groups.needsReview, groups.conversation, groups.resolved].map((list) => list.map((one) => one.id))).toEqual([["a"], ["c", "d"], ["b"]]);
  });
});

describe("the merge gate", () => {
  const cases: readonly (readonly [label: string, over: Partial<GitPr>, block: MergeBlock | null])[] = [
    ["clean", {}, null],
    ["behind can still merge", { mergeStateStatus: "BEHIND" }, null],
    ["merged", { state: "MERGED" }, MergeBlock.Merged],
    ["closed", { state: "CLOSED" }, MergeBlock.Closed],
    ["draft", { state: "DRAFT" }, MergeBlock.Draft],
    ["conflicts", { mergeable: "CONFLICTING" }, MergeBlock.Conflicts],
    ["blocked", { mergeStateStatus: "BLOCKED" }, MergeBlock.Blocked],
  ];
  test.each(cases)("%s", (_label, over, block) => {
    const gate = mergeGate(pr(over));
    expect(gate.available ? null : gate.block).toBe(block);
    if (!gate.available) expect(gate.reason.length).toBeGreaterThan(0);
  });
  test("update branch only when behind and not finished", () => {
    expect([pr({ mergeStateStatus: "BEHIND" }), pr({ mergeStateStatus: "BEHIND", state: "MERGED" }), pr()].map(canUpdateBranch)).toEqual([true, false, false]);
  });
});

describe("the attention dot, the summary text and the AI prompts", () => {
  test("the dot needs an open pull request with a failure or an unresolved thread", () => {
    const counts = (failing: number, unresolvedThreads: number) => ({ ...pr().counts, failing, unresolvedThreads });
    expect([pr({ counts: counts(1, 0) }), pr({ counts: counts(0, 2) }), pr({ counts: counts(0, 0) }), pr({ state: "MERGED", counts: counts(1, 1) })].map(prNeedsAttention)).toEqual([true, true, false, false]);
  });
  test("the failing text and the unavailable guidance", () => {
    expect(failingChecksText(2)).toBe("2 failing checks — Inspect details or start an AI fix pass");
    expect(["no_remote", "unsupported_forge", "cli_missing", "auth_required"].map((reason) => unavailableText(reason as never).length > 0)).toEqual([true, true, true, true]);
  });
  test("the fix prompt names the pull request, the failing checks and their links", () => {
    const checks: GitPrCheck[] = [
      { id: "1", name: "unit / 1", status: "completed", conclusion: "failure", detailsUrl: "https://ci.example/1" },
      { id: "2", name: "lint", status: "completed", conclusion: "success" },
    ];
    const prompt = fixChecksPrompt(pr(), failingChecksOf(checks));
    expect(prompt).toContain("#7");
    expect(prompt).toContain("- unit / 1 — https://ci.example/1");
    expect(prompt).not.toContain("lint");
  });
  test("the address prompt names the file, the line and the comment", () => {
    const prompt = addressThreadPrompt(pr(), THREADS[0]!);
    expect(prompt).toContain("src/a.ts:3");
    expect(prompt).toContain("ana: body a-c");
  });
});
