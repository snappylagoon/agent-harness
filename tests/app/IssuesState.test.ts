import { describe, expect, test } from "bun:test";

import type { GitIssueCapabilities, GitIssueRef, GitIssuesPage } from "@agent-harness/app/client/Issues";
import { PrFilter } from "@agent-harness/app/features/git/PrTabState";
import {
  INITIAL_ISSUES_VIEW, IDLE_LOAD, IssueSortKey, IssueStateFilter, IssuesViewEventKind, LoadEventKind, LoadPhase,
  commentCounts, filterComments, issueCapabilityFlags, issueCountLabel, issuesFilterToQuery, reduceIssuesView, reduceLoad,
} from "@agent-harness/app/features/issues/IssuesState";
import type { IssuesViewEvent, IssuesViewState, LoadEvent, LoadState } from "@agent-harness/app/features/issues/IssuesState";

const K = LoadEventKind;
type S = LoadState<string>;
const loading: S = { phase: LoadPhase.Loading };
const ready = (revision: number, value = "v"): S => ({ phase: LoadPhase.Ready, value, revision });
const refreshing = (revision: number, value = "v"): S => ({ phase: LoadPhase.Refreshing, value, revision });
const error: S = { phase: LoadPhase.Error, message: "boom" };
const unavailable: S = { phase: LoadPhase.Unavailable, reason: "cli_missing", detail: "no gh" };

describe("reduceLoad", () => {
  const cases: readonly (readonly [label: string, from: S, event: LoadEvent<string>, to: S])[] = [
    ["Idle + Open -> Loading", IDLE_LOAD, { kind: K.Open }, loading],
    ["Loading + Loaded -> Ready", loading, { kind: K.Loaded, value: "x", revision: 3 }, ready(3, "x")],
    ["Loading + Failed -> Error", loading, { kind: K.Failed, message: "boom" }, error],
    ["Loading + Unavailable -> Unavailable", loading, { kind: K.Unavailable, reason: "cli_missing", detail: "no gh" }, unavailable],
    ["Ready + Refresh -> Refreshing keeps the value", ready(2), { kind: K.Refresh }, refreshing(2)],
    ["Ready + Invalidated -> Refreshing", ready(2), { kind: K.Invalidated }, refreshing(2)],
    ["Refreshing + Loaded -> Ready", refreshing(2), { kind: K.Loaded, value: "n", revision: 3 }, ready(3, "n")],
    ["Refreshing + Loaded, same revision -> Ready", refreshing(2), { kind: K.Loaded, value: "n", revision: 2 }, ready(2, "n")],
    ["Refreshing + Loaded, lower revision is ignored", refreshing(5), { kind: K.Loaded, value: "old", revision: 4 }, refreshing(5)],
    ["Refreshing + Failed -> Ready, stale with an error line", refreshing(2), { kind: K.Failed, message: "offline", at: "t0" },
      { phase: LoadPhase.Ready, value: "v", revision: 2, staleSince: "t0", errorLine: "offline" }],
    ["Idle + Loaded is ignored", IDLE_LOAD, { kind: K.Loaded, value: "x", revision: 1 }, IDLE_LOAD],
    ["Idle + Refresh is ignored", IDLE_LOAD, { kind: K.Refresh }, IDLE_LOAD],
    ["Loading + Open is ignored", loading, { kind: K.Open }, loading],
    ["Ready + Failed is ignored", ready(1), { kind: K.Failed, message: "x" }, ready(1)],
    ["Ready + Loaded is ignored", ready(1), { kind: K.Loaded, value: "x", revision: 9 }, ready(1)],
    ["Refreshing + Refresh is ignored", refreshing(1), { kind: K.Refresh }, refreshing(1)],
    ["Error + Refresh is ignored", error, { kind: K.Refresh }, error],
    ["Unavailable + Loaded is ignored", unavailable, { kind: K.Loaded, value: "x", revision: 1 }, unavailable],
    ...([["Idle", IDLE_LOAD], ["Loading", loading], ["Ready", ready(1)], ["Refreshing", refreshing(1)], ["Error", error], ["Unavailable", unavailable]] as const)
      .map(([name, from]): readonly [string, S, LoadEvent<string>, S] => [`${name} + Close -> Idle`, from, { kind: K.Close }, IDLE_LOAD]),
  ];
  test.each(cases)("%s", (_label, from, event, to) => {
    expect(reduceLoad(from, event)).toEqual(to);
  });
});

const REF: GitIssueRef = { provider: "github", id: "7", key: "#7" } as GitIssueRef;
const V = IssuesViewEventKind;
const run = (...events: IssuesViewEvent[]): IssuesViewState => events.reduce(reduceIssuesView, INITIAL_ISSUES_VIEW);

describe("reduceIssuesView", () => {
  test("a filter change resets the page", () => {
    const s = run({ kind: V.NextPage, cursor: "c1" }, { kind: V.FilterChanged, change: { query: "bug" } });
    expect(s.filter).toMatchObject({ query: "bug", cursor: null, cursorStack: [] });
  });
  test("Next pushes the shown cursor", () => {
    const s = run({ kind: V.NextPage, cursor: "c1" }, { kind: V.NextPage, cursor: "c2" });
    expect(s.filter).toMatchObject({ cursor: "c2", cursorStack: [null, "c1"] });
  });
  test("Previous pops", () => {
    const s = run({ kind: V.NextPage, cursor: "c1" }, { kind: V.NextPage, cursor: "c2" }, { kind: V.PreviousPage });
    expect(s.filter).toMatchObject({ cursor: "c1", cursorStack: [null] });
  });
  test("Previous on the first page changes nothing", () => {
    expect(run({ kind: V.PreviousPage })).toBe(INITIAL_ISSUES_VIEW);
  });
  test("selecting an issue resets the comments filter and the detail", () => {
    const s = run({ kind: V.CommentsFilterChanged, filter: PrFilter.Bots }, { kind: V.IssueSelected, ref: REF });
    expect(s).toMatchObject({ selected: REF, commentsFilter: PrFilter.All, detail: IDLE_LOAD });
  });
  test("closing an issue clears the selection", () => {
    expect(run({ kind: V.IssueSelected, ref: REF }, { kind: V.IssueClosed }).selected).toBeNull();
  });
  test("a list event drives the list load", () => {
    expect(run({ kind: V.ListEvent, event: { kind: K.Open } }).list.phase).toBe(LoadPhase.Loading);
  });
  test("a detail event without a selection is ignored", () => {
    expect(run({ kind: V.DetailEvent, event: { kind: K.Open } })).toBe(INITIAL_ISSUES_VIEW);
  });
  test("a source change goes back to Idle and clears the selection and the paging", () => {
    const s = run({ kind: V.IssueSelected, ref: REF }, { kind: V.ListEvent, event: { kind: K.Open } }, { kind: V.NextPage, cursor: "c1" }, { kind: V.SourceChanged });
    expect(s).toMatchObject({ selected: null, list: IDLE_LOAD, detail: IDLE_LOAD, filter: { cursor: null, cursorStack: [] } });
  });
});

describe("helpers", () => {
  test("the wire filter leaves empty fields out", () => {
    expect(issuesFilterToQuery(INITIAL_ISSUES_VIEW)).toEqual({ state: IssueStateFilter.Open, sort: IssueSortKey.Updated, limit: 25 });
  });
  test("the wire filter carries the set fields", () => {
    const view = run({ kind: V.FilterChanged, change: { query: " bug ", assignee: "ana", labels: ["x"], author: "bo", state: IssueStateFilter.All } }, { kind: V.NextPage, cursor: "c1" });
    expect(issuesFilterToQuery(view)).toEqual({ query: "bug", state: "all", assignee: "ana", labels: ["x"], author: "bo", sort: "updated", cursor: "c1", limit: 25 });
  });
  test("capability flags come from the capabilities only", () => {
    const caps = { issueSearch: true, labels: false, milestones: true } as GitIssueCapabilities;
    expect(issueCapabilityFlags(caps)).toEqual({ canSearch: true, canFilterLabels: false, showMilestone: true });
  });
  const page = (n: number, total?: number, nextCursor?: string) => ({ items: new Array(n).fill(null), total, nextCursor }) as unknown as GitIssuesPage;
  test.each([
    ["total wins", page(25, 130, "c"), "130 issues"],
    ["one", page(1, 1), "1 issue"],
    ["more pages", page(25, undefined, "c"), "25+ issues"],
    ["last page", page(3), "3 issues"],
  ] as const)("count label: %s", (_l, p, text) => expect(issueCountLabel(p)).toBe(text));
  const items = [{ id: "a", isBot: false }, { id: "b", isBot: true }, { id: "c", isBot: false }];
  test.each([
    [PrFilter.All, ["a", "b", "c"]], [PrFilter.Humans, ["a", "c"]], [PrFilter.Bots, ["b"]],
  ] as const)("comments filter %s", (filter, ids) => expect(filterComments(items, filter).map((one) => one.id)).toEqual([...ids]));
  test("comment counts", () => {
    expect(commentCounts(items)).toEqual({ all: 3, humans: 2, bots: 1 });
  });
});
