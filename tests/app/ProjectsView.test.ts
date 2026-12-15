import { describe, expect, test } from "bun:test";

import {
  DEFAULT_SORT,
  DialogKind,
  EventKind,
  ListRead,
  PageStateKind,
  ProjectsFilter,
  SortDirection,
  SortKey,
  initialState,
  pageStateOf,
  reduce,
  rowsOf,
  visibleRows,
} from "@agent-harness/app/features/projects/ProjectsView";
import type { ProjectsViewEvent, ProjectsViewState, ProjectSummaryView } from "@agent-harness/app/features/projects/ProjectsView";
import type { ProjectView } from "@agent-harness/app/features/settings/Projects";

// The Projects page's view state (features/projects/ProjectsView.ts): the reducer's transitions, the filter, search and sort over the rows, and the body's state.

const start = initialState("list");
const settings = { kind: DialogKind.Settings, projectId: "p1" } as const;

describe("the reducer", () => {
  test.each<[string, ProjectsViewState, ProjectsViewEvent, Partial<ProjectsViewState>]>([
    ["the grid is chosen", start, { kind: EventKind.SetView, view: "grid" }, { view: "grid" }],
    ["a filter is chosen", start, { kind: EventKind.SetFilter, filter: ProjectsFilter.Open }, { filter: ProjectsFilter.Open }],
    ["a search is typed", start, { kind: EventKind.SetSearch, search: "shop" }, { search: "shop" }],
    ["sorting by the key already sorted flips it", start, { kind: EventKind.SetSort, key: SortKey.LastActive }, { sort: { key: SortKey.LastActive, direction: SortDirection.Ascending } }],
    ["sorting by another key starts ascending", start, { kind: EventKind.SetSort, key: SortKey.Name }, { sort: { key: SortKey.Name, direction: SortDirection.Ascending } }],
    ["a dialog opens", start, { kind: EventKind.OpenDialog, dialog: settings }, { dialog: settings }],
    ["a second dialog replaces the first", { ...start, dialog: settings }, { kind: EventKind.OpenDialog, dialog: { kind: DialogKind.Create } }, { dialog: { kind: DialogKind.Create } }],
    ["the dialog closes", { ...start, dialog: settings }, { kind: EventKind.CloseDialog }, { dialog: { kind: DialogKind.None } }],
    ["closing with none open changes nothing", start, { kind: EventKind.CloseDialog }, {}],
    ["a project that is still listed keeps its dialog", { ...start, dialog: settings }, { kind: EventKind.ProjectsRead, ids: ["p1", "p2"] }, { dialog: settings }],
    ["a project that is gone closes its dialog (stale)", { ...start, dialog: { kind: DialogKind.Remove, projectId: "p1" } }, { kind: EventKind.ProjectsRead, ids: ["p2"] }, { dialog: { kind: DialogKind.None } }],
    ["a dialog on no project is kept when the list changes", { ...start, dialog: { kind: DialogKind.Add } }, { kind: EventKind.ProjectsRead, ids: [] }, { dialog: { kind: DialogKind.Add } }],
  ])("%s", (_name, from, event, changed) => {
    expect(reduce(from, event)).toEqual({ ...from, ...changed });
  });

  test("an event that changes nothing returns the same state", () => {
    expect(reduce(start, { kind: EventKind.SetView, view: "list" })).toBe(start);
  });

  test("the first state shows the list, everything, the newest first", () => {
    expect(start).toMatchObject({ view: "list", filter: ProjectsFilter.All, search: "", sort: DEFAULT_SORT, dialog: { kind: DialogKind.None } });
  });
});

const NOW = Date.parse("2026-12-14T12:00:00Z");
const at = (daysAgo: number): string => new Date(NOW - daysAgo * 86_400_000).toISOString();
const project = (id: string, name: string, kind: ProjectView["kind"]): ProjectView => ({ id, name, slug: id, kind, tenant: "t", ownerId: "u", rootPath: `/base/${id}`, createdAt: at(30), updatedAt: at(30) });
const summary = (projectId: string, paths: string[], sessionCount: number, openSessionCount: number, lastActiveAt: string | null): ProjectSummaryView => ({ projectId, repos: paths.map((path) => ({ name: path.split("/").pop()!, path, kind: "git" })), sessionCount, openSessionCount, lastActiveAt });

const rows = rowsOf(
  [project("a", "Alpha", "coding"), project("b", "Beta", "folder"), project("c", "Gamma", "coding"), project("d", "Delta", "folder")],
  [summary("a", ["/w/alpha-api"], 3, 1, at(1)), summary("b", [], 0, 0, null), summary("c", ["/w/gamma", "/w/shared"], 5, 0, at(30))],
);
const view = (filter: ProjectsFilter, search = "", sort = DEFAULT_SORT) => ({ filter, search, sort });
const names = (shown: ReturnType<typeof visibleRows>): string[] => shown.map((row) => row.project.name);

describe("what is shown", () => {
  test.each<[string, ReturnType<typeof view>, string[]]>([
    ["all, newest first, no activity last", view(ProjectsFilter.All), ["Alpha", "Gamma", "Beta", "Delta"]],
    ["recent: a chat within two weeks", view(ProjectsFilter.Recent), ["Alpha"]],
    ["with open sessions", view(ProjectsFilter.Open), ["Alpha"]],
    ["coding", view(ProjectsFilter.Coding), ["Alpha", "Gamma"]],
    ["folder", view(ProjectsFilter.Folder), ["Beta", "Delta"]],
    ["a search in a linked folder's path", view(ProjectsFilter.All, "shared"), ["Gamma"]],
    ["a search in the name, any case", view(ProjectsFilter.All, "BETA"), ["Beta"]],
    ["a search and a filter together", view(ProjectsFilter.Folder, "delta"), ["Delta"]],
    ["a search that matches none", view(ProjectsFilter.All, "nothing"), []],
    ["by name, ascending", view(ProjectsFilter.All, "", { key: SortKey.Name, direction: SortDirection.Ascending }), ["Alpha", "Beta", "Delta", "Gamma"]],
    ["by sessions, most first", view(ProjectsFilter.All, "", { key: SortKey.Sessions, direction: SortDirection.Descending }), ["Gamma", "Alpha", "Beta", "Delta"]],
    ["by folders, most first", view(ProjectsFilter.All, "", { key: SortKey.Folders, direction: SortDirection.Descending }), ["Gamma", "Alpha", "Beta", "Delta"]],
  ])("%s", (_name, shown, expected) => {
    expect(names(visibleRows(rows, shown, NOW))).toEqual(expected);
  });

  test("a project with no summary yet counts as empty, and is still listed", () => {
    expect(rows.find((row) => row.project.id === "d")?.summary).toBeUndefined();
  });
});

describe("the body's state", () => {
  test.each<[string, Parameters<typeof pageStateOf>, PageStateKind]>([
    ["reading", [ListRead.Pending, 0, 0], PageStateKind.Loading],
    ["a host with no project store", [ListRead.NotConfigured, 0, 0], PageStateKind.Unavailable],
    ["a failed read", [ListRead.Failed, 0, 0], PageStateKind.Failed],
    ["no project at all", [ListRead.Done, 0, 0], PageStateKind.Empty],
    ["projects, none matching", [ListRead.Done, 3, 0], PageStateKind.NoMatch],
    ["projects shown", [ListRead.Done, 3, 2], PageStateKind.Ready],
  ])("%s", (_name, args, expected) => {
    expect(pageStateOf(...args)).toBe(expected);
  });
});
