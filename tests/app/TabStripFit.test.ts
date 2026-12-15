import { describe, expect, test } from "bun:test";

import { StripMode, stripModeOf } from "@agent-harness/app/features/layout/TabStripFit";
import { RightSidebarToggleSite, rightToggleDraws } from "@agent-harness/app/features/surfaces/RightSidebarToggle";

// The strip is 800 wide; the other parts of it (the sidebar toggle's room, other actions) reserve 80, so 720 is the room for the tabs and the "+" (32).

const strip = { stripWidth: 800, reservedWidth: 80, plusWidth: 32 };

describe("where the tab strip's \"+\" sits", () => {
  test.each([
    ["one tab", 140, StripMode.Fit],
    ["several tabs that fit", 500, StripMode.Fit],
    ["exactly full (tabs + plus = room)", 688, StripMode.Fit],
    ["one pixel over", 689, StripMode.Overflow],
    ["overflowing", 1400, StripMode.Overflow],
    ["no tabs", 0, StripMode.Fit],
  ] as const)("%s: %s px of tabs -> %s", (_name, tabsWidth, mode) => {
    expect(stripModeOf({ ...strip, tabsWidth })).toBe(mode);
  });
});

describe("when the main header's right toggle draws (so its overlay box may exist)", () => {
  test.each([
    ["no column", { open: false, available: false }, false],
    ["no column, open flag set", { open: true, available: false }, false],
    ["column closed", { open: false, available: true }, true],
    ["column open", { open: true, available: true }, false],
  ] as const)("%s", (_name, sidebar, draws) => {
    expect(rightToggleDraws(RightSidebarToggleSite.Main, sidebar)).toBe(draws);
    expect(rightToggleDraws(RightSidebarToggleSite.Column, sidebar)).toBe(sidebar.available && sidebar.open);
  });
});
