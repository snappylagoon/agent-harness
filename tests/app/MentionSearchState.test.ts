import { describe, expect, test } from "bun:test";

import {
  EffectKind,
  IDLE,
  MENTION_WAIT_MS,
  SearchEventType,
  SearchKind,
  SearchViewKind,
  reduceSearch,
  searchView,
} from "@agent-harness/app/features/chat/MentionSearchState";
import type { FileHit, SearchEvent, SearchState, SearchView } from "@agent-harness/app/features/chat/MentionSearchState";

const hit = (name: string): FileHit => ({ name, path: `src/${name}`, dir: "src", kind: "file", root: "/r" });
const A = [hit("a.ts")];
const B = [hit("b.ts"), hit("c.ts")];

const queryChanged = (query: string, listing = false): SearchEvent => ({ type: SearchEventType.QueryChanged, query, scope: "all", listing });
const waitElapsed = (ticket: number): SearchEvent => ({ type: SearchEventType.WaitElapsed, ticket });
const loadedEvent = (ticket: number, items: readonly FileHit[] = A): SearchEvent => ({ type: SearchEventType.Loaded, ticket, items });
const failedEvent = (ticket: number): SearchEvent => ({ type: SearchEventType.Failed, ticket, error: "boom" });
const retry: SearchEvent = { type: SearchEventType.Retry };
const closed: SearchEvent = { type: SearchEventType.Closed };

const waiting = (ticket = 1, previous: readonly FileHit[] = []): SearchState => ({
  kind: SearchKind.Waiting,
  query: "q",
  scope: "all",
  ticket,
  issued: ticket,
  previous,
});
const loading = (ticket = 1, previous: readonly FileHit[] = []): SearchState => ({
  kind: SearchKind.Loading,
  query: "q",
  scope: "all",
  ticket,
  issued: ticket,
  previous,
});
const loadedState = (items: readonly FileHit[] = A): SearchState => ({ kind: SearchKind.Loaded, query: "q", scope: "all", items, issued: 1 });
const failedState: SearchState = { kind: SearchKind.Failed, query: "q", scope: "all", error: "boom", issued: 1 };
const idleAfter: SearchState = { kind: SearchKind.Idle, issued: 1 };

const STATES: Record<SearchKind, SearchState> = {
  [SearchKind.Idle]: idleAfter,
  [SearchKind.Waiting]: waiting(),
  [SearchKind.Loading]: loading(),
  [SearchKind.Loaded]: loadedState(),
  [SearchKind.Failed]: failedState,
};

const NO_EFFECT = { kind: EffectKind.None };

test("the wait is 150 ms", () => {
  expect(MENTION_WAIT_MS).toBe(150);
});

describe("the transition table", () => {
  const rows: ReadonlyArray<[string, SearchState, SearchEvent, Partial<SearchState>, EffectKind]> = [
    ["Idle + QueryChanged -> Waiting, fresh ticket", IDLE, queryChanged("a"), { kind: SearchKind.Waiting, ticket: 1, previous: [] }, EffectKind.None],
    ["Waiting + QueryChanged -> Waiting, new ticket", waiting(1), queryChanged("ab"), { kind: SearchKind.Waiting, ticket: 2, query: "ab" }, EffectKind.None],
    ["Waiting + WaitElapsed(current) -> Loading", waiting(1), waitElapsed(1), { kind: SearchKind.Loading, ticket: 1 }, EffectKind.StartRequest],
    ["Loading + QueryChanged -> Waiting, in-flight cancelled", loading(1), queryChanged("ab"), { kind: SearchKind.Waiting, ticket: 2 }, EffectKind.Cancel],
    ["Loading + Loaded(current) -> Loaded", loading(1), loadedEvent(1, B), { kind: SearchKind.Loaded, items: B }, EffectKind.None],
    ["Loading + Failed(current) -> Failed", loading(1), failedEvent(1), { kind: SearchKind.Failed, error: "boom" }, EffectKind.None],
    ["Loaded + QueryChanged -> Waiting keeping the items", loadedState(A), queryChanged("ab"), { kind: SearchKind.Waiting, ticket: 2, previous: A }, EffectKind.None],
    ["Failed + Retry -> Loading, fresh ticket", failedState, retry, { kind: SearchKind.Loading, ticket: 2 }, EffectKind.StartRequest],
    ["Failed + QueryChanged -> Waiting", failedState, queryChanged("ab"), { kind: SearchKind.Waiting, ticket: 2, previous: [] }, EffectKind.None],
  ];
  test.each(rows)("%s", (_name, from, event, expected, effect) => {
    const step = reduceSearch(from, event);
    expect(step.state).toMatchObject(expected);
    expect(step.effect.kind).toBe(effect);
  });

  test("the request carries the ticket, query and scope", () => {
    expect(reduceSearch(waiting(1), waitElapsed(1)).effect).toEqual({ kind: EffectKind.StartRequest, ticket: 1, query: "q", scope: "all" });
  });

  test("Retry asks for a request with a ticket newer than the failed one", () => {
    expect(reduceSearch(failedState, retry).effect).toEqual({ kind: EffectKind.StartRequest, ticket: 2, query: "q", scope: "all" });
  });

  test("every query change issues a ticket larger than any before", () => {
    const first = reduceSearch(IDLE, queryChanged("a")).state;
    const second = reduceSearch(first, queryChanged("ab")).state;
    const third = reduceSearch(reduceSearch(second, waitElapsed(2)).state, queryChanged("abc")).state;
    expect([first, second, third].map((s) => (s.kind === SearchKind.Waiting ? s.ticket : 0))).toEqual([1, 2, 3]);
  });
});

describe("an empty query", () => {
  test("stays Idle when the scope lists nothing", () => {
    const step = reduceSearch(IDLE, queryChanged(""));
    expect(step.state).toBe(IDLE);
    expect(step.effect).toEqual(NO_EFFECT);
  });
  test("waits when the scope lists", () => {
    expect(reduceSearch(IDLE, queryChanged("", true)).state.kind).toBe(SearchKind.Waiting);
  });
  test("clearing the query after a search goes Idle and cancels", () => {
    const step = reduceSearch(loading(1), queryChanged(""));
    expect(step.state.kind).toBe(SearchKind.Idle);
    expect(step.effect.kind).toBe(EffectKind.Cancel);
  });
});

describe("stale events do nothing", () => {
  const rows: ReadonlyArray<[string, SearchState, SearchEvent]> = [
    ["WaitElapsed(old) in Waiting", waiting(2), waitElapsed(1)],
    ["WaitElapsed in Idle", idleAfter, waitElapsed(1)],
    ["WaitElapsed in Loading", loading(1), waitElapsed(1)],
    ["WaitElapsed in Loaded", loadedState(), waitElapsed(1)],
    ["WaitElapsed in Failed", failedState, waitElapsed(1)],
    ["Loaded(old) in Loading", loading(2), loadedEvent(1)],
    ["Failed(old) in Loading", loading(2), failedEvent(1)],
    ["Loaded in Waiting", waiting(2), loadedEvent(1)],
    ["Failed in Waiting", waiting(2), failedEvent(1)],
    ["Loaded in Loaded", loadedState(), loadedEvent(1, B)],
    ["Failed in Loaded", loadedState(), failedEvent(1)],
    ["Loaded in Failed", failedState, loadedEvent(1)],
    ["Failed in Failed", failedState, failedEvent(1)],
    ["Loaded in Idle", idleAfter, loadedEvent(1)],
    ["Failed in Idle", idleAfter, failedEvent(1)],
    ["Retry outside Failed (Idle)", idleAfter, retry],
    ["Retry outside Failed (Waiting)", waiting(), retry],
    ["Retry outside Failed (Loading)", loading(), retry],
    ["Retry outside Failed (Loaded)", loadedState(), retry],
    ["Closed in Idle", idleAfter, closed],
  ];
  test.each(rows)("%s", (_name, from, event) => {
    const step = reduceSearch(from, event);
    expect(step.state).toBe(from);
    expect(step.effect).toEqual(NO_EFFECT);
  });

  test("an answer that arrives after a newer query is ignored", () => {
    const newer = reduceSearch(loading(1), queryChanged("ab")).state;
    expect(reduceSearch(newer, loadedEvent(1, B)).state).toBe(newer);
  });
});

describe("Closed", () => {
  test.each(Object.values(SearchKind).filter((k) => k !== SearchKind.Idle))("from %s goes Idle and cancels", (kind) => {
    const step = reduceSearch(STATES[kind], closed);
    expect(step.state).toEqual({ kind: SearchKind.Idle, issued: 1 });
    expect(step.effect.kind).toBe(EffectKind.Cancel);
  });
  test("a ticket issued before Closed is not reused after it", () => {
    const idle = reduceSearch(waiting(5), closed).state;
    expect(reduceSearch(idle, queryChanged("a")).state).toMatchObject({ ticket: 6 });
  });
});

describe("kept items", () => {
  test("Loaded -> Waiting -> Loading keeps the items on screen", () => {
    const wait = reduceSearch(loadedState(A), queryChanged("ab")).state;
    expect(searchView(wait)).toEqual({ kind: SearchViewKind.Loading, items: A });
    expect(searchView(reduceSearch(wait, waitElapsed(2)).state)).toEqual({ kind: SearchViewKind.Loading, items: A });
  });
  test("a failure drops them", () => {
    expect(searchView(reduceSearch(failedState, queryChanged("ab")).state)).toEqual({ kind: SearchViewKind.Loading, items: [] });
  });
});

describe("every event type has an answer in every state", () => {
  const events: Record<SearchEventType, SearchEvent> = {
    [SearchEventType.QueryChanged]: queryChanged("z"),
    [SearchEventType.WaitElapsed]: waitElapsed(1),
    [SearchEventType.Loaded]: loadedEvent(1),
    [SearchEventType.Failed]: failedEvent(1),
    [SearchEventType.Retry]: retry,
    [SearchEventType.Closed]: closed,
  };
  const cells = Object.values(SearchKind).flatMap((kind) => Object.values(SearchEventType).map((type) => [kind, type] as const));
  test.each(cells)("%s + %s", (kind, type) => {
    const step = reduceSearch(STATES[kind], events[type]);
    expect(Object.values(SearchKind)).toContain(step.state.kind);
    expect(Object.values(EffectKind)).toContain(step.effect.kind);
  });
});

describe("searchView", () => {
  const rows: ReadonlyArray<[string, SearchState, SearchView]> = [
    ["Idle", IDLE, { kind: SearchViewKind.Idle }],
    ["Waiting", waiting(1, A), { kind: SearchViewKind.Loading, items: A }],
    ["Loading", loading(1), { kind: SearchViewKind.Loading, items: [] }],
    ["Loaded with items", loadedState(B), { kind: SearchViewKind.List, items: B }],
    ["Loaded with none", loadedState([]), { kind: SearchViewKind.Empty }],
    ["Failed", failedState, { kind: SearchViewKind.Error, message: "boom", canRetry: true }],
  ];
  test.each(rows)("%s", (_name, state, view) => {
    expect(searchView(state)).toEqual(view);
  });
});
