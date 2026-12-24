import { assertNever } from "@agent-harness/client-sdk";

import type { GitIssue, GitIssueCapabilities, GitIssueRef, GitIssuesFilter, GitIssuesPage } from "../../client/Issues";
import type { GitPrUnavailableReason } from "../../client/PullRequests";
import { PrFilter } from "../git/PrTabState";

/**
 * State of the Issues view (plan 4.5). One load shape serves the list and the detail:
 *
 *   Idle       --Open-->                 Loading
 *   Loading    --Loaded-->               Ready         (Failed: Error, Unavailable: Unavailable)
 *   Ready      --Refresh | Invalidated-> Refreshing
 *   Refreshing --Loaded-->               Ready         (Failed: Ready with `staleSince` and `errorLine`)
 *   any        --Close-->                Idle
 * A `Loaded` with a revision lower than the held one is ignored. Every other event/phase pair changes nothing.
 */

export const LoadPhase = { Idle: "idle", Loading: "loading", Ready: "ready", Refreshing: "refreshing", Error: "error", Unavailable: "unavailable" } as const;
export type LoadPhase = (typeof LoadPhase)[keyof typeof LoadPhase];

export type LoadState<T> =
  | { readonly phase: typeof LoadPhase.Idle }
  | { readonly phase: typeof LoadPhase.Loading }
  | { readonly phase: typeof LoadPhase.Ready; readonly value: T; readonly revision: number; readonly staleSince?: string; readonly errorLine?: string }
  | { readonly phase: typeof LoadPhase.Refreshing; readonly value: T; readonly revision: number }
  | { readonly phase: typeof LoadPhase.Error; readonly message: string }
  | { readonly phase: typeof LoadPhase.Unavailable; readonly reason: GitPrUnavailableReason; readonly detail: string };

export const LoadEventKind = {
  Open: "open", Loaded: "loaded", Failed: "failed", Unavailable: "unavailable", Refresh: "refresh", Invalidated: "invalidated", Close: "close",
} as const;
export type LoadEvent<T> =
  | { readonly kind: typeof LoadEventKind.Open }
  | { readonly kind: typeof LoadEventKind.Loaded; readonly value: T; readonly revision: number }
  | { readonly kind: typeof LoadEventKind.Failed; readonly message: string; /** When the failure happened (ISO), shown as the age of the kept data. */ readonly at?: string }
  | { readonly kind: typeof LoadEventKind.Unavailable; readonly reason: GitPrUnavailableReason; readonly detail: string }
  | { readonly kind: typeof LoadEventKind.Refresh }
  | { readonly kind: typeof LoadEventKind.Invalidated }
  | { readonly kind: typeof LoadEventKind.Close };

export const IDLE_LOAD: LoadState<never> = { phase: LoadPhase.Idle };

export function reduceLoad<T>(state: LoadState<T>, event: LoadEvent<T>): LoadState<T> {
  if (event.kind === LoadEventKind.Close) return IDLE_LOAD;
  switch (state.phase) {
    case LoadPhase.Idle:
      return event.kind === LoadEventKind.Open ? { phase: LoadPhase.Loading } : state;
    case LoadPhase.Loading:
      switch (event.kind) {
        case LoadEventKind.Loaded: return { phase: LoadPhase.Ready, value: event.value, revision: event.revision };
        case LoadEventKind.Failed: return { phase: LoadPhase.Error, message: event.message };
        case LoadEventKind.Unavailable: return { phase: LoadPhase.Unavailable, reason: event.reason, detail: event.detail };
        case LoadEventKind.Open: case LoadEventKind.Refresh: case LoadEventKind.Invalidated: return state;
        default: return assertNever(event, "load event");
      }
    case LoadPhase.Ready:
      return event.kind === LoadEventKind.Refresh || event.kind === LoadEventKind.Invalidated
        ? { phase: LoadPhase.Refreshing, value: state.value, revision: state.revision } : state;
    case LoadPhase.Refreshing:
      switch (event.kind) {
        case LoadEventKind.Loaded: return event.revision < state.revision ? state : { phase: LoadPhase.Ready, value: event.value, revision: event.revision };
        case LoadEventKind.Failed: return { phase: LoadPhase.Ready, value: state.value, revision: state.revision, staleSince: event.at ?? "", errorLine: event.message };
        case LoadEventKind.Open: case LoadEventKind.Unavailable: case LoadEventKind.Refresh: case LoadEventKind.Invalidated: return state;
        default: return assertNever(event, "load event");
      }
    case LoadPhase.Error: case LoadPhase.Unavailable:
      return state;
    default: return assertNever(state, "load phase");
  }
}

// ---- The Issues view ----

export const IssueStateFilter = { Open: "open", Closed: "closed", All: "all" } as const;
export type IssueStateFilter = (typeof IssueStateFilter)[keyof typeof IssueStateFilter];
export const IssueSortKey = { Updated: "updated", Created: "created", Comments: "comments" } as const;
export type IssueSortKey = (typeof IssueSortKey)[keyof typeof IssueSortKey];

export type IssuesFilterState = {
  readonly query: string;
  readonly state: IssueStateFilter;
  readonly assignee: string;
  readonly labels: readonly string[];
  readonly author: string;
  readonly sort: IssueSortKey;
  /** The cursor of the shown page; `null` is the first page. */
  readonly cursor: string | null;
  /** The cursors of the pages before the shown one (for Previous). */
  readonly cursorStack: readonly (string | null)[];
  readonly limit: number;
};

export type IssuesViewState = {
  readonly filter: IssuesFilterState;
  readonly selected: GitIssueRef | null;
  readonly commentsFilter: PrFilter;
  readonly list: LoadState<GitIssuesPage>;
  readonly detail: LoadState<unknown>;
};

export const DEFAULT_ISSUES_LIMIT = 25;

export const INITIAL_ISSUES_VIEW: IssuesViewState = {
  filter: { query: "", state: IssueStateFilter.Open, assignee: "", labels: [], author: "", sort: IssueSortKey.Updated, cursor: null, cursorStack: [], limit: DEFAULT_ISSUES_LIMIT },
  selected: null,
  commentsFilter: PrFilter.All,
  list: IDLE_LOAD,
  detail: IDLE_LOAD,
};

export const IssuesViewEventKind = {
  FilterChanged: "filter_changed", NextPage: "next_page", PreviousPage: "previous_page", IssueSelected: "issue_selected", IssueClosed: "issue_closed",
  ListEvent: "list_event", DetailEvent: "detail_event", CommentsFilterChanged: "comments_filter_changed", SourceChanged: "source_changed",
} as const;
export type IssuesViewEvent =
  | { readonly kind: typeof IssuesViewEventKind.FilterChanged; readonly change: Partial<Omit<IssuesFilterState, "cursor" | "cursorStack">> }
  | { readonly kind: typeof IssuesViewEventKind.NextPage; readonly cursor: string }
  | { readonly kind: typeof IssuesViewEventKind.PreviousPage }
  | { readonly kind: typeof IssuesViewEventKind.IssueSelected; readonly ref: GitIssueRef }
  | { readonly kind: typeof IssuesViewEventKind.IssueClosed }
  | { readonly kind: typeof IssuesViewEventKind.ListEvent; readonly event: LoadEvent<GitIssuesPage> }
  | { readonly kind: typeof IssuesViewEventKind.DetailEvent; readonly event: LoadEvent<unknown> }
  | { readonly kind: typeof IssuesViewEventKind.CommentsFilterChanged; readonly filter: PrFilter }
  | { readonly kind: typeof IssuesViewEventKind.SourceChanged };

export function reduceIssuesView(state: IssuesViewState, event: IssuesViewEvent): IssuesViewState {
  switch (event.kind) {
    case IssuesViewEventKind.FilterChanged:
      return { ...state, filter: { ...state.filter, ...event.change, cursor: null, cursorStack: [] } };
    case IssuesViewEventKind.NextPage:
      return { ...state, filter: { ...state.filter, cursor: event.cursor, cursorStack: [...state.filter.cursorStack, state.filter.cursor] } };
    case IssuesViewEventKind.PreviousPage: {
      const { cursorStack } = state.filter;
      if (cursorStack.length === 0) return state;
      return { ...state, filter: { ...state.filter, cursor: cursorStack[cursorStack.length - 1] ?? null, cursorStack: cursorStack.slice(0, -1) } };
    }
    case IssuesViewEventKind.IssueSelected:
      return { ...state, selected: event.ref, commentsFilter: PrFilter.All, detail: IDLE_LOAD };
    case IssuesViewEventKind.IssueClosed:
      return { ...state, selected: null, detail: IDLE_LOAD };
    case IssuesViewEventKind.ListEvent:
      return { ...state, list: reduceLoad(state.list, event.event) };
    case IssuesViewEventKind.DetailEvent:
      return state.selected === null ? state : { ...state, detail: reduceLoad(state.detail, event.event) };
    case IssuesViewEventKind.CommentsFilterChanged:
      return { ...state, commentsFilter: event.filter };
    case IssuesViewEventKind.SourceChanged:
      return { ...INITIAL_ISSUES_VIEW, filter: { ...state.filter, cursor: null, cursorStack: [] } };
    default: return assertNever(event, "issues view event");
  }
}

// ---- Helpers ----

/** The list filter of the wire: empty fields are left out. */
export function issuesFilterToQuery(view: Pick<IssuesViewState, "filter">): GitIssuesFilter {
  const { query, state, assignee, labels, author, sort, cursor, limit } = view.filter;
  return {
    ...(query.trim() === "" ? {} : { query: query.trim() }),
    state,
    ...(assignee === "" ? {} : { assignee }),
    ...(labels.length === 0 ? {} : { labels: [...labels] }),
    ...(author === "" ? {} : { author }),
    sort,
    ...(cursor === null ? {} : { cursor }),
    limit,
  };
}

export type IssueCapabilityFlags = { readonly canSearch: boolean; readonly canFilterLabels: boolean; readonly showMilestone: boolean };

/** What the view may offer; it reads the capabilities of the provider, never the provider itself. */
export const issueCapabilityFlags = (capabilities: GitIssueCapabilities): IssueCapabilityFlags => ({
  canSearch: capabilities.issueSearch,
  canFilterLabels: capabilities.labels,
  showMilestone: capabilities.milestones,
});

/** `12 issues` with a total; `25+ issues` when a next page exists. */
export function issueCountLabel(page: Pick<GitIssuesPage, "items" | "total" | "nextCursor">): string {
  const exact = page.total !== undefined;
  const count = page.total ?? page.items.length;
  const more = !exact && page.nextCursor !== undefined;
  return `${count}${more ? "+" : ""} ${count === 1 && !more ? "issue" : "issues"}`;
}

export const filterComments = <C extends { readonly isBot: boolean }>(items: readonly C[], filter: PrFilter): readonly C[] => {
  switch (filter) {
    case PrFilter.All: return items;
    case PrFilter.Humans: return items.filter((one) => !one.isBot);
    case PrFilter.Bots: return items.filter((one) => one.isBot);
    default: return assertNever(filter, "comments filter");
  }
};

export const commentCounts = (items: readonly { readonly isBot: boolean }[]): Readonly<Record<PrFilter, number>> => ({
  [PrFilter.All]: items.length,
  [PrFilter.Humans]: filterComments(items, PrFilter.Humans).length,
  [PrFilter.Bots]: filterComments(items, PrFilter.Bots).length,
});

export type { GitIssue };
