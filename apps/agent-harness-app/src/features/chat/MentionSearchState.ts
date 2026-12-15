import { assertNever } from "@agent-harness/client-sdk";

// The search lifecycle behind `@` (docs/specs/2026-12-15-composer-mentions-plan.md, State machines 2), pure: no React, no network, no timers.
// The hook that owns the timer and the request runs the effect the reducer returns. A ticket names one wait and the request that follows it;
// every query change issues a new one, so an answer or a timer of an older ticket is stale and does nothing. `/` and `$` filter in memory and
// never come here.

/** How long a query waits after the last key before the request starts. The first character after `@` waits the same; `/` and `$` never wait. */
export const MENTION_WAIT_MS = 150;

/** One match of a file search, structurally the `files.find` item (the integration step narrows it to the SDK type). */
export type FileHit = {
  readonly name: string;
  readonly path: string;
  readonly dir: string;
  readonly kind: "file" | "folder";
  readonly root: string;
};

/** The scope of a search (what the typed prefix selects); a plain string here, the integration step narrows it. */
export type SearchScope = string;

export const SearchKind = { Idle: "idle", Waiting: "waiting", Loading: "loading", Loaded: "loaded", Failed: "failed" } as const;
export type SearchKind = (typeof SearchKind)[keyof typeof SearchKind];

// `issued` is the last ticket handed out, carried by every state so the next one is always fresh.
export type SearchState =
  | { readonly kind: typeof SearchKind.Idle; readonly issued: number }
  | {
      readonly kind: typeof SearchKind.Waiting;
      readonly query: string;
      readonly scope: SearchScope;
      readonly ticket: number;
      readonly issued: number;
      /** The last items, kept on screen until the new ones arrive (empty from Idle or after a failure). */
      readonly previous: readonly FileHit[];
    }
  | {
      readonly kind: typeof SearchKind.Loading;
      readonly query: string;
      readonly scope: SearchScope;
      readonly ticket: number;
      readonly issued: number;
      readonly previous: readonly FileHit[];
    }
  | {
      readonly kind: typeof SearchKind.Loaded;
      readonly query: string;
      readonly scope: SearchScope;
      readonly items: readonly FileHit[];
      readonly issued: number;
    }
  | { readonly kind: typeof SearchKind.Failed; readonly query: string; readonly scope: SearchScope; readonly error: string; readonly issued: number };

export const IDLE: SearchState = { kind: SearchKind.Idle, issued: 0 };

export const SearchEventType = {
  QueryChanged: "query_changed",
  WaitElapsed: "wait_elapsed",
  Loaded: "loaded",
  Failed: "failed",
  Retry: "retry",
  Closed: "closed",
} as const;
export type SearchEventType = (typeof SearchEventType)[keyof typeof SearchEventType];

export type SearchEvent =
  /** `listing`: the scope lists something for an empty query (a bare `@` lists the roots' top entries); without it an empty query stays Idle. */
  | { readonly type: typeof SearchEventType.QueryChanged; readonly query: string; readonly scope: SearchScope; readonly listing: boolean }
  | { readonly type: typeof SearchEventType.WaitElapsed; readonly ticket: number }
  | { readonly type: typeof SearchEventType.Loaded; readonly ticket: number; readonly items: readonly FileHit[] }
  | { readonly type: typeof SearchEventType.Failed; readonly ticket: number; readonly error: string }
  | { readonly type: typeof SearchEventType.Retry }
  | { readonly type: typeof SearchEventType.Closed };

export const EffectKind = { None: "none", StartRequest: "startRequest", Cancel: "cancel" } as const;
export type EffectKind = (typeof EffectKind)[keyof typeof EffectKind];

/** What the caller does after a transition: nothing, start the request of a ticket, or cancel the pending timer and request. */
export type SearchEffect =
  | { readonly kind: typeof EffectKind.None }
  | { readonly kind: typeof EffectKind.StartRequest; readonly ticket: number; readonly query: string; readonly scope: SearchScope }
  | { readonly kind: typeof EffectKind.Cancel };

export type SearchStep = { readonly state: SearchState; readonly effect: SearchEffect };

const NONE: SearchEffect = { kind: EffectKind.None };
const CANCEL: SearchEffect = { kind: EffectKind.Cancel };

const unchanged = (state: SearchState): SearchStep => ({ state, effect: NONE });

/** The items still worth showing while the next ones arrive. */
function itemsOf(state: SearchState): readonly FileHit[] {
  switch (state.kind) {
    case SearchKind.Loaded:
      return state.items;
    case SearchKind.Waiting:
    case SearchKind.Loading:
      return state.previous;
    case SearchKind.Idle:
    case SearchKind.Failed:
      return [];
    default:
      return assertNever(state);
  }
}

function queryChanged(state: SearchState, event: Extract<SearchEvent, { type: typeof SearchEventType.QueryChanged }>): SearchStep {
  if (event.query === "" && !event.listing) {
    return state.kind === SearchKind.Idle ? unchanged(state) : { state: { kind: SearchKind.Idle, issued: state.issued }, effect: CANCEL };
  }
  const ticket = state.issued + 1;
  const waiting: SearchState = {
    kind: SearchKind.Waiting,
    query: event.query,
    scope: event.scope,
    ticket,
    issued: ticket,
    previous: itemsOf(state),
  };
  return { state: waiting, effect: state.kind === SearchKind.Loading ? CANCEL : NONE };
}

function waitElapsed(state: SearchState, ticket: number): SearchStep {
  if (state.kind !== SearchKind.Waiting || state.ticket !== ticket) return unchanged(state);
  const loading: SearchState = { ...state, kind: SearchKind.Loading };
  return { state: loading, effect: { kind: EffectKind.StartRequest, ticket, query: state.query, scope: state.scope } };
}

function loaded(state: SearchState, ticket: number, items: readonly FileHit[]): SearchStep {
  if (state.kind !== SearchKind.Loading || state.ticket !== ticket) return unchanged(state);
  return { state: { kind: SearchKind.Loaded, query: state.query, scope: state.scope, items, issued: state.issued }, effect: NONE };
}

function failed(state: SearchState, ticket: number, error: string): SearchStep {
  if (state.kind !== SearchKind.Loading || state.ticket !== ticket) return unchanged(state);
  return { state: { kind: SearchKind.Failed, query: state.query, scope: state.scope, error, issued: state.issued }, effect: NONE };
}

function retry(state: SearchState): SearchStep {
  if (state.kind !== SearchKind.Failed) return unchanged(state);
  const ticket = state.issued + 1;
  const loading: SearchState = { kind: SearchKind.Loading, query: state.query, scope: state.scope, ticket, issued: ticket, previous: [] };
  return { state: loading, effect: { kind: EffectKind.StartRequest, ticket, query: state.query, scope: state.scope } };
}

function closed(state: SearchState): SearchStep {
  return state.kind === SearchKind.Idle ? unchanged(state) : { state: { kind: SearchKind.Idle, issued: state.issued }, effect: CANCEL };
}

/** The one transition function: every event has an answer in every state; a stale or meaningless event returns the same state object. */
export function reduceSearch(state: SearchState, event: SearchEvent): SearchStep {
  switch (event.type) {
    case SearchEventType.QueryChanged:
      return queryChanged(state, event);
    case SearchEventType.WaitElapsed:
      return waitElapsed(state, event.ticket);
    case SearchEventType.Loaded:
      return loaded(state, event.ticket, event.items);
    case SearchEventType.Failed:
      return failed(state, event.ticket, event.error);
    case SearchEventType.Retry:
      return retry(state);
    case SearchEventType.Closed:
      return closed(state);
    default:
      return assertNever(event);
  }
}

// ── the view ─────────────────────────────────────────────────────────────────────

export const SearchViewKind = { Idle: "idle", Loading: "loading", List: "list", Empty: "empty", Error: "error" } as const;
export type SearchViewKind = (typeof SearchViewKind)[keyof typeof SearchViewKind];

/** What the popover draws; derived from the state, so the UI keeps no flags. `loading` shows the last items (if any) above the loading row. */
export type SearchView =
  | { readonly kind: typeof SearchViewKind.Idle }
  | { readonly kind: typeof SearchViewKind.Loading; readonly items: readonly FileHit[] }
  | { readonly kind: typeof SearchViewKind.List; readonly items: readonly FileHit[] }
  | { readonly kind: typeof SearchViewKind.Empty }
  | { readonly kind: typeof SearchViewKind.Error; readonly message: string; readonly canRetry: boolean };

export function searchView(state: SearchState): SearchView {
  switch (state.kind) {
    case SearchKind.Idle:
      return { kind: SearchViewKind.Idle };
    case SearchKind.Waiting:
    case SearchKind.Loading:
      return { kind: SearchViewKind.Loading, items: state.previous };
    case SearchKind.Loaded:
      return state.items.length === 0 ? { kind: SearchViewKind.Empty } : { kind: SearchViewKind.List, items: state.items };
    case SearchKind.Failed:
      return { kind: SearchViewKind.Error, message: state.error, canRetry: true };
    default:
      return assertNever(state);
  }
}
