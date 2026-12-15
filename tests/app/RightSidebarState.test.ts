import { expect, test } from "bun:test";

import { Axis } from "@agent-harness/app/features/layout/Constants";
import { topRightGroup } from "@agent-harness/app/features/layout/Layout";
import type { DockTree } from "@agent-harness/app/features/layout/Layout";
import { RightSidebarEventKind as Kind, RightSidebarPhase as Phase, isRightSidebarKey, reduceRightSidebar, shownWidth } from "@agent-harness/app/features/surfaces/RightSidebarState";
import type { RightSidebarEvent, RightSidebarState } from "@agent-harness/app/features/surfaces/RightSidebarState";

// The right column's state machine as a table: one row per (state, event) pair that matters, including the stale ones (they change nothing).

const closed: RightSidebarState = { phase: Phase.Closed, width: 320 };
const opened: RightSidebarState = { phase: Phase.Open, width: 320 };
const resizing: RightSidebarState = { phase: Phase.Resizing, width: 320, live: 400 };
const VIEWPORT = 2000;

test.each<[string, RightSidebarState, RightSidebarEvent, RightSidebarState]>([
  ["closed + toggle opens, width kept", closed, { kind: Kind.Toggle }, opened],
  ["closed + show opens", closed, { kind: Kind.Show }, opened],
  ["closed ignores hide", closed, { kind: Kind.Hide }, closed],
  ["closed ignores a stale drag move", closed, { kind: Kind.DragMove, width: 500 }, closed],
  ["closed ignores a stale drag end", closed, { kind: Kind.DragEnd }, closed],
  ["closed ignores a width key", closed, { kind: Kind.SetWidth, width: 500 }, closed],
  ["open + toggle closes", opened, { kind: Kind.Toggle }, closed],
  ["open + hide closes", opened, { kind: Kind.Hide }, closed],
  ["open + drag start resizes from the width", opened, { kind: Kind.DragStart }, { phase: Phase.Resizing, width: 320, live: 320 }],
  ["open + width below the minimum is clamped", opened, { kind: Kind.SetWidth, width: 100 }, { phase: Phase.Open, width: 240 }],
  ["open + width above the maximum is clamped", opened, { kind: Kind.SetWidth, width: 9000 }, { phase: Phase.Open, width: 640 }],
  ["open + reset goes to the default", { phase: Phase.Open, width: 500 }, { kind: Kind.ResetWidth }, opened],
  ["open ignores a stale drag end", opened, { kind: Kind.DragEnd }, opened],
  ["resizing + move follows, clamped", resizing, { kind: Kind.DragMove, width: 9000 }, { ...resizing, live: 640 }],
  ["resizing + end commits the live width", resizing, { kind: Kind.DragEnd }, { phase: Phase.Open, width: 400 }],
  ["resizing + cancel keeps the old width", resizing, { kind: Kind.DragCancel }, opened],
  ["resizing + toggle closes and drops the drag", resizing, { kind: Kind.Toggle }, closed],
])("%s", (_name, state, event, expected) => {
  expect(reduceRightSidebar(state, event, VIEWPORT)).toEqual(expected);
});

test("a no-op event returns the same state object", () => {
  expect(reduceRightSidebar(closed, { kind: Kind.Hide }, VIEWPORT)).toBe(closed);
});

test("the shown width is the live one only while resizing", () => {
  expect([shownWidth(closed), shownWidth(opened), shownWidth(resizing)]).toEqual([320, 320, 400]);
});

const base = { key: "b", ctrlKey: true, metaKey: false, shiftKey: true, altKey: false, repeat: false };
test.each([
  ["Ctrl+Shift+B", base, true],
  ["Cmd+Shift+B", { ...base, ctrlKey: false, metaKey: true }, true],
  ["with Caps Lock the key is B", { ...base, key: "B" }, true],
  ["Ctrl+B is the left sidebar's", { ...base, shiftKey: false }, false],
  ["Ctrl+Alt+Shift+B is another chord", { ...base, altKey: true }, false],
  ["Shift+B alone is typing", { ...base, ctrlKey: false }, false],
  ["a held key does not repeat", { ...base, repeat: true }, false],
  ["another letter", { ...base, key: "k" }, false],
])("the shortcut, %s", (_name, event, expected) => {
  expect(isRightSidebarKey(event)).toBe(expected);
});

const group = (id: string): DockTree => ({ type: "group", id, tabs: [], active: null });
test.each<[string, DockTree, string]>([
  ["a lone group", group("a"), "a"],
  ["the last of a row", { type: "split", direction: Axis.Row, sizes: [1, 1], children: [group("a"), group("b")] }, "b"],
  ["the first of a column", { type: "split", direction: Axis.Column, sizes: [1, 1], children: [group("a"), group("b")] }, "a"],
  ["nested: a column in the last of a row", { type: "split", direction: Axis.Row, sizes: [1, 1], children: [group("a"), { type: "split", direction: Axis.Column, sizes: [1, 1], children: [group("b"), group("c")] }] }, "b"],
])("the top-right group, %s", (_name, tree, expected) => {
  expect(topRightGroup(tree)?.id).toBe(expected);
});
