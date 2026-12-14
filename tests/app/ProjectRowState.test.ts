import { describe, expect, test } from "bun:test";

import { REST, RowEventKind, RowStateKind, reduceRow, settingsRevealed } from "@agent-harness/app/features/sidebar/ProjectRowState";
import type { RowState } from "@agent-harness/app/features/sidebar/ProjectRowState";

// The project selector row's state machine (features/sidebar/ProjectRowState.ts): the transition table, and when the Settings button is available.

const hover: RowState = { kind: RowStateKind.Hover };
const focus: RowState = { kind: RowStateKind.Focus };
const menuBackRest: RowState = { kind: RowStateKind.Menu, back: RowStateKind.Rest };
const menuBackHover: RowState = { kind: RowStateKind.Menu, back: RowStateKind.Hover };

describe("project row transitions", () => {
  test.each<[string, RowState, (typeof RowEventKind)[keyof typeof RowEventKind], RowState]>([
    ["rest, pointer enters", REST, RowEventKind.PointerEnter, hover],
    ["hover, pointer leaves", hover, RowEventKind.PointerLeave, REST],
    ["rest, keyboard focus", REST, RowEventKind.KeyboardFocus, focus],
    ["focus, focus leaves", focus, RowEventKind.FocusLeave, REST],
    ["focus, pointer leaves keeps focus", focus, RowEventKind.PointerLeave, focus],
    ["hover, keyboard focus stays hover", hover, RowEventKind.KeyboardFocus, hover],
    ["hover, focus leaves stays hover", hover, RowEventKind.FocusLeave, hover],
    ["hover, menu opens", hover, RowEventKind.MenuOpen, menuBackHover],
    ["focus, menu opens", focus, RowEventKind.MenuOpen, menuBackRest],
    ["menu, pointer leaves", menuBackHover, RowEventKind.PointerLeave, menuBackRest],
    ["menu, pointer enters", menuBackRest, RowEventKind.PointerEnter, menuBackHover],
    ["menu, focus returns to the trigger", menuBackRest, RowEventKind.KeyboardFocus, menuBackRest],
    ["menu closed, pointer away: the stuck-button case", menuBackRest, RowEventKind.MenuClose, REST],
    ["menu closed, pointer over", menuBackHover, RowEventKind.MenuClose, hover],
    ["menu closed twice (stale event)", REST, RowEventKind.MenuClose, REST],
    ["project lost from hover", hover, RowEventKind.ProjectLost, REST],
    ["project lost from menu", menuBackHover, RowEventKind.ProjectLost, REST],
  ])("%s", (_name, from, event, to) => {
    expect(reduceRow(from, { kind: event })).toEqual(to);
  });
});

describe("project row settings button", () => {
  test.each<[RowState, boolean, boolean]>([
    [REST, true, false],
    [hover, true, true],
    [focus, true, true],
    [menuBackHover, true, true],
    [menuBackRest, true, false],
    [hover, false, false],
    [focus, false, false],
  ])("state %p with project %p: available %p", (state, hasProject, available) => {
    expect(settingsRevealed(state, hasProject)).toBe(available);
  });
});
