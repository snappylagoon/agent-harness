import type { MethodResult } from "@agent-harness/client-sdk";

import { matchesSearch, readView } from "../settings/Collection";
import type { CollectionView } from "../settings/Collection";
import { KIND_LABEL } from "../settings/Projects";
import type { ProjectView } from "../settings/Projects";

// The view state of the Projects page (docs/APP.md, "Projects page"): how the projects are shown (list or grid), which are shown (a filter and a search), in
// which order, and which dialog is open on which project. One reducer owns it; what the page enables is derived from it. The data (the projects and their summaries)
// is not here: it is the queries'.
//
//   dialog | OpenDialog(d) | CloseDialog | ProjectsRead(ids) when d targets a project that is not in ids
//   -------+---------------+-------------+--------------------------------------------------------------
//   none   | d             | none        | none
//   any    | d (replaces)  | none        | none (the project is gone: the dialog's work is moot)
//
// View, filter, search and sort change independently of the dialog and of one another. `SetSort` on the key already sorted flips the direction; on another key it starts ascending
// (descending for the last-active date, newest first).

export type ProjectSummaryView = MethodResult<"projects.summaries">["items"][number];

/** The storage key of the view the person chose (`Collection.ts`: remembered per person on this device, like the other collections). */
export const PROJECTS_VIEW_KEY = "projects";

export const ProjectsFilter = { All: "all", Recent: "recent", Open: "open", Coding: "coding", Folder: "folder" } as const;
export type ProjectsFilter = (typeof ProjectsFilter)[keyof typeof ProjectsFilter];

export const FILTER_OPTIONS: readonly { readonly value: ProjectsFilter; readonly label: string }[] = [
  { value: ProjectsFilter.All, label: "All" },
  { value: ProjectsFilter.Recent, label: "Recent" },
  { value: ProjectsFilter.Open, label: "With open sessions" },
  { value: ProjectsFilter.Coding, label: "Coding" },
  { value: ProjectsFilter.Folder, label: "Folder" },
];

/** A project is recent when a chat of it was active within this many days. */
export const RECENT_DAYS = 14;
const DAY_MS = 86_400_000;

export const SortKey = { Name: "name", Folders: "folders", Sessions: "sessions", LastActive: "last_active" } as const;
export type SortKey = (typeof SortKey)[keyof typeof SortKey];
export const SortDirection = { Ascending: "ascending", Descending: "descending" } as const;
export type SortDirection = (typeof SortDirection)[keyof typeof SortDirection];
export type Sort = { readonly key: SortKey; readonly direction: SortDirection };

export const DialogKind = { None: "none", Create: "create", Add: "add", Settings: "settings", Remove: "remove" } as const;
export type Dialog =
  | { readonly kind: typeof DialogKind.None }
  | { readonly kind: typeof DialogKind.Create }
  | { readonly kind: typeof DialogKind.Add }
  | { readonly kind: typeof DialogKind.Settings; readonly projectId: string }
  | { readonly kind: typeof DialogKind.Remove; readonly projectId: string };

export type ProjectsViewState = { readonly view: CollectionView; readonly filter: ProjectsFilter; readonly search: string; readonly sort: Sort; readonly dialog: Dialog };

export const DEFAULT_SORT: Sort = { key: SortKey.LastActive, direction: SortDirection.Descending };

export const initialState = (view: CollectionView = readView(PROJECTS_VIEW_KEY)): ProjectsViewState => ({ view, filter: ProjectsFilter.All, search: "", sort: DEFAULT_SORT, dialog: { kind: DialogKind.None } });

export const EventKind = { SetView: "set_view", SetFilter: "set_filter", SetSearch: "set_search", SetSort: "set_sort", OpenDialog: "open_dialog", CloseDialog: "close_dialog", ProjectsRead: "projects_read" } as const;
export type ProjectsViewEvent =
  | { readonly kind: typeof EventKind.SetView; readonly view: CollectionView }
  | { readonly kind: typeof EventKind.SetFilter; readonly filter: ProjectsFilter }
  | { readonly kind: typeof EventKind.SetSearch; readonly search: string }
  | { readonly kind: typeof EventKind.SetSort; readonly key: SortKey }
  | { readonly kind: typeof EventKind.OpenDialog; readonly dialog: Dialog }
  | { readonly kind: typeof EventKind.CloseDialog }
  /** The projects as the host last listed them: a dialog on one that is not among them closes (it was removed elsewhere). */
  | { readonly kind: typeof EventKind.ProjectsRead; readonly ids: readonly string[] };

const NO_DIALOG: Dialog = { kind: DialogKind.None };

export function reduce(state: ProjectsViewState, event: ProjectsViewEvent): ProjectsViewState {
  switch (event.kind) {
    case EventKind.SetView:
      return state.view === event.view ? state : { ...state, view: event.view };
    case EventKind.SetFilter:
      return state.filter === event.filter ? state : { ...state, filter: event.filter };
    case EventKind.SetSearch:
      return state.search === event.search ? state : { ...state, search: event.search };
    case EventKind.SetSort:
      return {
        ...state,
        sort:
          state.sort.key === event.key
            ? { key: event.key, direction: state.sort.direction === SortDirection.Ascending ? SortDirection.Descending : SortDirection.Ascending }
            : { key: event.key, direction: event.key === SortKey.LastActive ? SortDirection.Descending : SortDirection.Ascending },
      };
    case EventKind.OpenDialog:
      return { ...state, dialog: event.dialog };
    case EventKind.CloseDialog:
      return state.dialog.kind === DialogKind.None ? state : { ...state, dialog: NO_DIALOG };
    case EventKind.ProjectsRead:
      return (state.dialog.kind === DialogKind.Settings || state.dialog.kind === DialogKind.Remove) && !event.ids.includes(state.dialog.projectId) ? { ...state, dialog: NO_DIALOG } : state;
  }
}

/** A project of the list with what `projects.summaries` says of it; the summary is missing while it is read, or when it could not be. */
export type ProjectRow = { readonly project: ProjectView; readonly summary: ProjectSummaryView | undefined };

export function rowsOf(projects: readonly ProjectView[], summaries: readonly ProjectSummaryView[] | undefined): ProjectRow[] {
  const byId = new Map((summaries ?? []).map((summary) => [summary.projectId, summary]));
  return projects.map((project) => ({ project, summary: byId.get(project.id) }));
}

const sessionCount = (row: ProjectRow): number => row.summary?.sessionCount ?? 0;
const openCount = (row: ProjectRow): number => row.summary?.openSessionCount ?? 0;
const folderCount = (row: ProjectRow): number => row.summary?.repos.length ?? 0;
const lastActive = (row: ProjectRow): number | null => (row.summary?.lastActiveAt == null ? null : new Date(row.summary.lastActiveAt).getTime());

export function matchesFilter(row: ProjectRow, filter: ProjectsFilter, now: number): boolean {
  switch (filter) {
    case ProjectsFilter.All:
      return true;
    case ProjectsFilter.Recent: {
      const at = lastActive(row);
      return at !== null && now - at <= RECENT_DAYS * DAY_MS;
    }
    case ProjectsFilter.Open:
      return openCount(row) > 0;
    case ProjectsFilter.Coding:
    case ProjectsFilter.Folder:
      return row.project.kind === filter;
  }
}

/** The texts a search looks in: the name, the slug, the kind, and each linked folder's name and path. */
export const searchTexts = (row: ProjectRow): string[] => [row.project.name, row.project.slug, KIND_LABEL[row.project.kind], ...(row.summary?.repos ?? []).flatMap((repo) => [repo.name, repo.path])];

function compare(a: ProjectRow, b: ProjectRow, key: SortKey): number {
  switch (key) {
    case SortKey.Name:
      return a.project.name.localeCompare(b.project.name);
    case SortKey.Folders:
      return folderCount(a) - folderCount(b);
    case SortKey.Sessions:
      return sessionCount(a) - sessionCount(b);
    case SortKey.LastActive:
      return (lastActive(a) ?? 0) - (lastActive(b) ?? 0);
  }
}

/** The rows that pass the filter and the search, in the order of `sort`; a tie is by name. A project with no activity is last when the newest comes first. */
export function visibleRows(rows: readonly ProjectRow[], view: Pick<ProjectsViewState, "filter" | "search" | "sort">, now: number): ProjectRow[] {
  const sign = view.sort.direction === SortDirection.Ascending ? 1 : -1;
  return rows
    .filter((row) => matchesFilter(row, view.filter, now) && matchesSearch(view.search, ...searchTexts(row)))
    .sort((a, b) => sign * compare(a, b, view.sort.key) || a.project.name.localeCompare(b.project.name));
}

export const PageStateKind = { Loading: "loading", Unavailable: "unavailable", Failed: "failed", Empty: "empty", NoMatch: "no_match", Ready: "ready" } as const;
export type PageStateKind = (typeof PageStateKind)[keyof typeof PageStateKind];

/** How the read of the list stands: one of four, so a read cannot be pending and failed at once. */
export const ListRead = { Pending: "pending", Failed: "failed", NotConfigured: "not_configured", Done: "done" } as const;
export type ListRead = (typeof ListRead)[keyof typeof ListRead];

/** What the body of the page shows, from the read of the list and the counts: one state, so an empty list and an empty search are never mixed up. */
export function pageStateOf(read: ListRead, total: number, shown: number): PageStateKind {
  if (read === ListRead.Pending) return PageStateKind.Loading;
  if (read === ListRead.NotConfigured) return PageStateKind.Unavailable;
  if (read === ListRead.Failed) return PageStateKind.Failed;
  if (total === 0) return PageStateKind.Empty;
  return shown === 0 ? PageStateKind.NoMatch : PageStateKind.Ready;
}

/** `aria-sort` of a column header. */
export const ariaSortOf = (sort: Sort, key: SortKey): "ascending" | "descending" | "none" => (sort.key === key ? sort.direction : "none");
