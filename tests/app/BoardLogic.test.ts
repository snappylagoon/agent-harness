import { describe, expect, test } from "bun:test";

import { ISSUE_CLOSE_REASONS, ISSUE_STATES, ISSUE_TRANSITIONS as CORE_TRANSITIONS } from "@agent-harness/core";
import { AiErrorCode } from "@agent-harness/core";
import { ISSUE_LABEL_KEY as CORE_ISSUE_LABEL_KEY } from "@agent-harness/sessions/services/DelegateIssues";
import type { BoardIssue, BoardColumn } from "@agent-harness/app/features/board/Board";
import {
  BOARD_COLUMNS, ISSUE_CLOSE_REASON, ISSUE_ERROR, ISSUE_LABEL_KEY, ISSUE_STATE, ISSUE_TRANSITIONS, TASKS_VIEW_KEY, assigneeLabel, assigneeRef, assigneesOf, canMove, columnOf, filterIssues, groupIssues, issueNumberOf, moveTarget, tasksScopeOf, DELEGATE_TASKS, parseAssignee, readTasksView, stateLabel, subtreeOf, targetsOf, writeTasksView,
} from "@agent-harness/app/features/board/Board";

const issue = (number: number, over: Partial<BoardIssue> = {}): BoardIssue =>
  ({ id: `i${number}`, number, title: `T${number}`, state: "open", closeReason: null, assigneeKind: null, assigneeRef: null, position: 0, parentId: null, labels: [], updatedAt: "t", ...over }) as BoardIssue;

describe("board logic", () => {
  test.each([
    [undefined, "board"],
    ["list", "list"],
    ["board", "board"],
    ["junk", "board"],
  ])("the stored view %p reads as %s", (stored, view) => {
    const store = { getItem: () => stored ?? null, setItem: () => undefined };
    expect(readTasksView(store)).toBe(view as never);
  });

  test("a blocked storage reads as the board and swallows a write", () => {
    const blocked = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(readTasksView(blocked)).toBe("board");
    expect(() => writeTasksView("list", blocked)).not.toThrow();
    const kept = new Map<string, string>();
    writeTasksView("list", { getItem: (key) => kept.get(key) ?? null, setItem: (key, value) => void kept.set(key, value) });
    expect(kept.get(TASKS_VIEW_KEY)).toBe("list");
  });

  test("any closed task reads as Done", () => {
    expect(stateLabel(issue(1, { state: "closed" }))).toBe("Done");
  });

  test("the spelled wire values and the table are the core's", () => {
    expect(Object.values(ISSUE_STATE)).toEqual([...ISSUE_STATES]);
    expect(Object.values(ISSUE_CLOSE_REASON)).toEqual([...ISSUE_CLOSE_REASONS]);
    expect(ISSUE_TRANSITIONS).toEqual(CORE_TRANSITIONS);
    expect(Object.values(ISSUE_ERROR).sort()).toEqual([AiErrorCode.IssueConflict, AiErrorCode.IssueTransitionInvalid].sort());
    expect(BOARD_COLUMNS.map((column) => column.id)).toEqual([...ISSUE_STATES]);
    expect(ISSUE_LABEL_KEY).toBe(CORE_ISSUE_LABEL_KEY);
  });

  test.each([
    ["the own issue and what is below it, at any depth", 1, [1, 2, 3]],
    ["a child's own subtree", 2, [2, 3]],
    ["a leaf", 5, [5]],
    ["a number with no issue", 9, []],
  ])("subtreeOf: %s", (_name, own, numbers) => {
    const issues = [issue(1), issue(2, { parentId: "i1" }), issue(3, { parentId: "i2" }), issue(4), issue(5, { parentId: "i4" })];
    expect(subtreeOf(issues, own).map((one) => one.number)).toEqual(numbers);
  });

  test("subtreeOf stops on a cycle", () => {
    const issues = [issue(1, { parentId: "i2" }), issue(2, { parentId: "i1" })];
    expect(subtreeOf(issues, 1).map((one) => one.number)).toEqual([1, 2]);
  });

  test.each([
    ["a root chat sees everything", false, 3, DELEGATE_TASKS.Own, { kind: "all" }],
    ["a delegate with its issue starts on its own", true, 3, DELEGATE_TASKS.Own, { kind: "own", ownNumber: 3 }],
    ["a delegate switched to the whole chat", true, 3, DELEGATE_TASKS.Whole, { kind: "whole", switchable: true }],
    ["a delegate without an issue label sees the whole chat, nothing to switch to", true, null, DELEGATE_TASKS.Own, { kind: "whole", switchable: false }],
  ])("tasksScopeOf: %s", (_name, isDelegate, own, choice, scope) => {
    expect(tasksScopeOf(isDelegate, own, choice)).toEqual(scope as never);
  });

  test.each([
    [{ [ISSUE_LABEL_KEY]: "7" }, 7],
    [{ team: "a" }, null],
    [{ [ISSUE_LABEL_KEY]: "x" }, null],
    [{ [ISSUE_LABEL_KEY]: "0" }, null],
    [undefined, null],
  ])("the delegate's issue number from the labels %p is %p", (labels, number) => {
    expect(issueNumberOf(labels)).toBe(number);
  });

  test.each([
    ["open", { state: "open" }],
    ["in_progress", { state: "in_progress" }],
    ["in_review", { state: "in_review" }],
    ["closed", { state: "closed", closeReason: "completed" }],
  ] as [BoardColumn, object][])("a drop on %s sends %j", (column, target) => {
    expect(moveTarget(column)).toEqual(target as never);
  });

  test("issues are grouped by state, ordered by position then number, set-aside ones only on request", () => {
    const list = [
      issue(3, { position: 1 }),
      issue(2),
      issue(1),
      issue(4, { state: "closed", closeReason: "completed" }),
      issue(5, { state: "closed", closeReason: "not_planned" }),
      issue(6, { state: "in_review" }),
    ];
    const groups = groupIssues(list);
    expect(groups.open.map((one) => one.number)).toEqual([1, 2, 3]);
    expect(groups.closed.map((one) => one.number)).toEqual([4]);
    expect(groups.in_review.map((one) => one.number)).toEqual([6]);
    expect(groupIssues(list, true).closed.map((one) => one.number)).toEqual([4, 5]);
    expect(columnOf(list[3] as BoardIssue)).toBe("closed");
  });

  test.each([
    ["open", "in_review", true],
    ["open", "open", false],
    ["in_review", "closed", true],
    ["closed", "in_review", false],
    ["closed", "closed", false],
    ["closed", "open", true],
  ] as [BoardIssue["state"], BoardColumn, boolean][])("%s to %s is %p", (from, to, legal) => {
    expect(canMove(issue(1, { state: from }), to)).toBe(legal);
  });

  test("the targets of a card are the legal columns in order", () => {
    expect(targetsOf(issue(1, { state: "closed" })).map((column) => column.label)).toEqual(["Open", "In progress"]);
  });

  test("assignees: label, ref, parse, filter and the list of a board", () => {
    const agent = issue(1, { assigneeKind: "agent", assigneeRef: "builder" });
    const person = issue(2, { assigneeKind: "person", assigneeRef: "ana", state: "in_progress" });
    const none = issue(3);
    expect([assigneeLabel(agent), assigneeRef(agent), assigneeLabel(none), assigneeRef(none)]).toEqual(["builder", "agent:builder", "", null]);
    expect(parseAssignee("agent:builder")).toEqual({ kind: "agent", ref: "builder" });
    expect([parseAssignee(""), parseAssignee("robot:x"), parseAssignee("agent:")]).toEqual([null, null, null]);
    const list = [agent, person, none];
    expect(filterIssues(list, { assignee: "agent:builder" })).toEqual([agent]);
    expect(filterIssues(list, { state: "in_progress" })).toEqual([person]);
    expect(filterIssues(list, { state: null, assignee: null })).toEqual(list);
    expect(assigneesOf(list)).toEqual([{ ref: "person:ana", label: "ana" }, { ref: "agent:builder", label: "builder" }]);
  });
});
