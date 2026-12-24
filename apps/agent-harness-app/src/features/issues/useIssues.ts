import { useCallback, useEffect, useReducer, useRef } from "react";
import type { Dispatch } from "react";

import type { GitTarget } from "../../client/Git";
import { useGitIssue, useGitIssuesList } from "../../client/Issues";
import type { GitIssueCapabilities, GitIssueDetail, GitIssueSource, GitIssuesList, GitIssuesPage } from "../../client/Issues";
import {
  INITIAL_ISSUES_VIEW, IssuesViewEventKind, LoadEventKind, LoadPhase, issuesFilterToQuery, reduceIssuesView,
} from "./IssuesState";
import type { IssuesViewEvent, IssuesViewState, LoadEvent } from "./IssuesState";

type FetchStatus = "fetching" | "paused" | "idle";
/** The query result as one union on `status`: only a failed query has an error, only a settled one can have data. */
type QueryLike<T> =
  | { readonly status: "pending"; readonly fetchStatus: FetchStatus; readonly data: undefined }
  | { readonly status: "error"; readonly fetchStatus: FetchStatus; readonly data: T | undefined; readonly error: Error }
  | { readonly status: "success"; readonly fetchStatus: FetchStatus; readonly data: T };

/**
 * Feeds the result of a query into a `LoadState` reducer as events. `scope` names what is loaded (`null`: nothing, the state stays idle).
 * Every delivery takes a higher revision than the one before, so an older answer cannot replace a newer one.
 * A background fetch (window focus, invalidation) moves a ready state to refreshing first.
 */
function useLoadBridge<D, V>(query: QueryLike<D>, scope: string | null, emit: (event: LoadEvent<V>) => void, eventsOf: (data: D, revision: number) => readonly LoadEvent<V>[]): void {
  const revision = useRef(0);
  const latest = useRef({ emit, eventsOf });
  latest.current = { emit, eventsOf };
  useEffect(() => {
    if (scope === null) return;
    latest.current.emit({ kind: LoadEventKind.Open });
    latest.current.emit({ kind: LoadEventKind.Refresh });
  }, [scope]);
  useEffect(() => {
    if (scope === null) return;
    const { emit: send, eventsOf: toEvents } = latest.current;
    if (query.fetchStatus === "fetching") {
      send({ kind: LoadEventKind.Refresh });
    } else if (query.status === "error") {
      send({ kind: LoadEventKind.Failed, message: query.error.message, at: new Date().toISOString() });
    } else if (query.data !== undefined) {
      revision.current += 1;
      for (const event of toEvents(query.data, revision.current)) send(event);
    }
  }, [scope, query.status, query.fetchStatus, query.data, query.status === "error" ? query.error : null]);
}

/** A list answer as load events: `unavailable` is also a failure line, so a refreshing view keeps its data and says why. */
const listEvents = (data: GitIssuesList, revision: number): readonly LoadEvent<GitIssuesPage>[] =>
  data.status === "ok"
    ? [{ kind: LoadEventKind.Loaded, value: data, revision }]
    : [{ kind: LoadEventKind.Unavailable, reason: data.reason, detail: data.detail }, { kind: LoadEventKind.Failed, message: data.detail, at: new Date().toISOString() }];

export type UseIssues = {
  readonly view: IssuesViewState;
  readonly dispatch: Dispatch<IssuesViewEvent>;
  /** The page shown: the loaded one, kept while a refresh runs. */
  readonly page: GitIssuesPage | null;
  /** The capabilities of the last page read; kept while the next page loads, `null` before the first. */
  readonly capabilities: GitIssueCapabilities | null;
  readonly detail: { readonly data: GitIssueDetail | undefined; readonly source: GitIssueSource | undefined };
  readonly refresh: () => void;
  readonly retry: () => void;
};

/** The data of the Issues view: the list of the filter, the detail of the selected issue and the state of both. */
export function useIssues(target: GitTarget | null, repo: string | null): UseIssues {
  const [view, dispatch] = useReducer(reduceIssuesView, INITIAL_ISSUES_VIEW);
  const filter = issuesFilterToQuery(view);
  const list = useGitIssuesList(target, repo, filter, { refetchOnWindowFocus: true });
  const sourceKey = target === null || repo === null ? null : JSON.stringify([target, repo]);
  const filterKey = JSON.stringify(filter);

  // A new target or repo starts over; a new filter refreshes. The source effect is first, so it wins on mount.
  useEffect(() => { dispatch({ kind: IssuesViewEventKind.SourceChanged }); }, [sourceKey]);
  // The filter effect comes before the bridge: a cached answer must find the state refreshing.
  const filterRefresh = useRef(filterKey);
  useEffect(() => {
    if (filterRefresh.current === filterKey) return;
    filterRefresh.current = filterKey;
    dispatch({ kind: IssuesViewEventKind.ListEvent, event: { kind: LoadEventKind.Refresh } });
  }, [filterKey]);
  useLoadBridge(list, sourceKey, useCallback((event: LoadEvent<GitIssuesPage>) => dispatch({ kind: IssuesViewEventKind.ListEvent, event }), []), listEvents);

  const listState = view.list;
  const page = listState.phase === LoadPhase.Ready || listState.phase === LoadPhase.Refreshing ? listState.value : null;
  const capabilities = useRef<GitIssueCapabilities | null>(null);
  if (page !== null) capabilities.current = page.capabilities;
  const source = page?.source;
  const selected = view.selected;
  const detail = useGitIssue(target, repo, selected, source, { refetchOnWindowFocus: true });
  useLoadBridge<GitIssueDetail, unknown>(detail, selected === null ? null : selected.id, useCallback((event: LoadEvent<unknown>) => dispatch({ kind: IssuesViewEventKind.DetailEvent, event }), []), (data, revision) => [{ kind: LoadEventKind.Loaded, value: data, revision }]);

  const refresh = useCallback(() => { void list.refetch(); if (selected !== null) void detail.refetch(); }, [list, detail, selected]);
  const retry = useCallback(() => {
    dispatch({ kind: IssuesViewEventKind.ListEvent, event: { kind: LoadEventKind.Close } });
    dispatch({ kind: IssuesViewEventKind.ListEvent, event: { kind: LoadEventKind.Open } });
    void list.refetch();
  }, [list]);
  return { view, dispatch, page, capabilities: capabilities.current, detail: { data: detail.data, source }, refresh, retry };
}
