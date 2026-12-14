import { describe, expect, test } from "bun:test";

import { ALL, ArchivedKind, FlowEventType, FlowPhase, IDLE, NO_FILTERS, NO_PROJECT, archivedRows, confirmText, deleteOrder, filterArchived, interactive, kindOf, projectsOf, reduceFlow, selectedOf } from "@agent-harness/app/features/settings/ArchivedSessions";
import type { ArchivedSession, Flow, FlowEvent } from "@agent-harness/app/features/settings/ArchivedSessions";

// Settings > Sessions > Archived as data: what kind a row is, the filters, the delete order, the selection and bulk flow as a table, the confirmation text.

const session = (id: string, title: string | null, at: string, parentSessionId: string | null = null, model?: string): ArchivedSession => ({ id, title, agentRef: "assistant", updatedAt: at, labels: model === undefined ? {} : { model }, parentSessionId });
const projects = new Map([["p1", { id: "pr1", name: "Atlas" }], ["p2", { id: "pr2", name: "Borealis" }]]);
const rows = archivedRows([session("c1", "Chat one", "2026-05-01T00:00:00Z", null, "demo:fast"), session("p1", "Atlas work", "2026-05-03T00:00:00Z"), session("p2", "Borealis work", "2026-05-02T00:00:00Z"), session("s1", null, "2026-05-04T00:00:00Z", "p1")], projects);

describe("archivedRows", () => {
  test("newest archived first, with the kind, project and model of each", () => {
    expect(rows.map((row) => [row.id, row.kind, row.projectName, row.model, row.title])).toEqual([
      ["s1", ArchivedKind.SubAgent, null, null, "Untitled session"],
      ["p1", ArchivedKind.ProjectSession, "Atlas", null, "Atlas work"],
      ["p2", ArchivedKind.ProjectSession, "Borealis", null, "Borealis work"],
      ["c1", ArchivedKind.Chat, null, "demo:fast", "Chat one"],
    ]);
  });

  test.each([
    [{ parentSessionId: "x" }, "pr1", ArchivedKind.SubAgent],
    [{ parentSessionId: null }, "pr1", ArchivedKind.ProjectSession],
    [{ parentSessionId: null }, null, ArchivedKind.Chat],
  ] as const)("%j with project %s is %s", (one, project, kind) => {
    expect(kindOf(one, project)).toBe(kind);
  });
});

describe("filterArchived", () => {
  test.each([
    ["no filter", NO_FILTERS, ["s1", "p1", "p2", "c1"]],
    ["a search word in the title", { ...NO_FILTERS, search: "work" }, ["p1", "p2"]],
    ["a search word in the model", { ...NO_FILTERS, search: "fast" }, ["c1"]],
    ["a search word in the project name", { ...NO_FILTERS, search: "borealis" }, ["p2"]],
    ["the chat kind", { ...NO_FILTERS, kind: ArchivedKind.Chat }, ["c1"]],
    ["the sub-agent kind", { ...NO_FILTERS, kind: ArchivedKind.SubAgent }, ["s1"]],
    ["one project", { ...NO_FILTERS, project: "pr2" }, ["p2"]],
    ["no project", { ...NO_FILTERS, project: NO_PROJECT }, ["s1", "c1"]],
    ["kind and project together", { ...NO_FILTERS, kind: ArchivedKind.Chat, project: "pr1" }, []],
    ["all projects", { ...NO_FILTERS, project: ALL }, ["s1", "p1", "p2", "c1"]],
  ])("%s", (_name, filters, ids) => {
    expect(filterArchived(rows, filters).map((row) => row.id)).toEqual(ids);
  });

  test("the projects to choose from, by name", () => {
    expect(projectsOf(rows)).toEqual([{ id: "pr1", name: "Atlas" }, { id: "pr2", name: "Borealis" }]);
  });
});

describe("deleteOrder", () => {
  test("a sub-agent goes before its lead; the rest keep their order", () => {
    expect(deleteOrder(rows, ["p1", "c1", "s1"])).toEqual(["s1", "p1", "c1"]);
  });
});

describe("reduceFlow", () => {
  const ORDER = ["a", "b", "c", "d"];
  const selecting = (selected: string[], anchor: string | null = null): Flow => ({ phase: FlowPhase.Selecting, selected, anchor });
  const confirming = (ids: string[], selection: string[] = [], all = false): Flow => ({ phase: FlowPhase.Confirming, ids, all, selection });
  const deleting = (remaining: string[], succeeded = 0, failures: { id: string; message: string }[] = [], total = remaining.length + succeeded + failures.length): Flow => ({ phase: FlowPhase.Deleting, total, remaining, succeeded, failures });
  const ev = {
    toggle: (id: string): FlowEvent => ({ type: FlowEventType.Toggle, id }),
    range: (id: string): FlowEvent => ({ type: FlowEventType.Range, id, order: ORDER }),
    del: (ids: string[]): FlowEvent => ({ type: FlowEventType.RequestDelete, ids }),
    ok: (id: string): FlowEvent => ({ type: FlowEventType.Result, id, error: null }),
    bad: (id: string, error = "boom"): FlowEvent => ({ type: FlowEventType.Result, id, error }),
    plain: (type: typeof FlowEventType.Clear | typeof FlowEventType.Cancel | typeof FlowEventType.Confirm | typeof FlowEventType.Stop | typeof FlowEventType.Dismiss): FlowEvent => ({ type }),
  };

  test.each<[string, Flow, FlowEvent, Flow]>([
    ["a tick leaves idle for selecting", IDLE, ev.toggle("a"), selecting(["a"], "a")],
    ["a second tick adds", selecting(["a"], "a"), ev.toggle("c"), selecting(["a", "c"], "c")],
    ["unticking the last one goes back to idle", selecting(["a"], "a"), ev.toggle("a"), IDLE],
    ["select many ticks the shown rows", IDLE, { type: FlowEventType.SelectMany, ids: ORDER }, selecting(ORDER, "a")],
    ["a shift-click ticks the range from the last tick", selecting(["a"], "a"), ev.range("c"), selecting(["a", "b", "c"], "c")],
    ["a shift-click with no earlier tick is a plain tick", IDLE, ev.range("c"), selecting(["c"], "c")],
    ["clear leaves selecting for idle", selecting(["a", "b"]), ev.plain(FlowEventType.Clear), IDLE],
    ["delete asks first, keeping the selection", selecting(["a", "b"]), ev.del(["a", "b"]), confirming(["a", "b"], ["a", "b"])],
    ["delete of one row from idle asks first", IDLE, ev.del(["d"]), confirming(["d"])],
    ["delete of nothing does nothing", IDLE, ev.del([]), IDLE],
    ["cancel goes back to the selection", confirming(["a"], ["a", "b"]), ev.plain(FlowEventType.Cancel), selecting(["a", "b"])],
    ["cancel with no selection goes to idle", confirming(["d"]), ev.plain(FlowEventType.Cancel), IDLE],
    ["confirm starts deleting", confirming(["a", "b"]), ev.plain(FlowEventType.Confirm), deleting(["a", "b"])],
    ["a result takes one off", deleting(["a", "b"]), ev.ok("a"), deleting(["b"], 1, [], 2)],
    ["the last good result ends in idle", deleting(["b"], 1, [], 2), ev.ok("b"), IDLE],
    ["a failure is listed and the rest go on", deleting(["a", "b"]), ev.bad("a"), deleting(["b"], 0, [{ id: "a", message: "boom" }], 2)],
    ["the last result with a failure ends with errors", deleting(["b"], 0, [{ id: "a", message: "boom" }], 2), ev.ok("b"), { phase: FlowPhase.DoneWithErrors, action: "delete", total: 2, succeeded: 1, failures: [{ id: "a", message: "boom" }] }],
    ["stop leaves what was not reached and what failed ticked", deleting(["c", "d"], 1, [{ id: "a", message: "x" }], 4), ev.plain(FlowEventType.Stop), selecting(["c", "d", "a"])],
    ["dismiss ticks the failed ones to try again", { phase: FlowPhase.DoneWithErrors, action: "delete", total: 2, succeeded: 1, failures: [{ id: "a", message: "x" }] }, ev.plain(FlowEventType.Dismiss), selecting(["a"])],
    ["restore runs at once", selecting(["a"], "a"), { type: FlowEventType.RequestRestore, ids: ["a"] }, { phase: FlowPhase.Restoring, total: 1, remaining: ["a"], succeeded: 0, failures: [] }],
    // stale or misplaced events change nothing
    ["a tick while confirming", confirming(["a"]), ev.toggle("b"), confirming(["a"])],
    ["a delete request while deleting", deleting(["a"]), ev.del(["b"]), deleting(["a"])],
    ["a result after a stop", selecting(["c"]), ev.ok("a"), selecting(["c"])],
    ["a result for a row that is not in the run", deleting(["a"]), ev.ok("z"), deleting(["a"])],
    ["confirm with no dialog", IDLE, ev.plain(FlowEventType.Confirm), IDLE],
    ["dismiss outside the error state", selecting(["a"]), ev.plain(FlowEventType.Dismiss), selecting(["a"])],
  ])("%s", (_name, from, event, to) => {
    expect(reduceFlow(from, event)).toEqual(to);
  });

  test("what is ticked, and when the rows may be acted on", () => {
    expect(selectedOf(selecting(["a"]))).toEqual(["a"]);
    expect(selectedOf(confirming(["a"]))).toEqual([]);
    expect([IDLE, selecting(["a"]), confirming(["a"]), deleting(["a"])].map(interactive)).toEqual([true, true, false, false]);
  });
});

describe("confirmText", () => {
  test.each([
    [["a"], "Old", false, "Delete this archived session?", /"Old".*cannot be undone/],
    [["a", "b", "c"], null, false, "Delete 3 archived sessions?", /cannot be undone/],
    [["a", "b"], null, true, "Delete all 2 archived sessions?", /cannot be undone/],
  ] as const)("%j", (ids, title, all, heading, body) => {
    const text = confirmText(ids, title, all);
    expect(text.title).toBe(heading);
    expect(text.body).toMatch(body);
  });
});
