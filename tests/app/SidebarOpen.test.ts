import { expect, test } from "bun:test";

import { SidebarOpenEventKind as Kind, reduceSidebarOpen } from "@agent-harness/app/components/ui/lib/sidebar-open";
import type { SidebarOpenEvent, SidebarOpenState } from "@agent-harness/app/components/ui/lib/sidebar-open";

const closed: SidebarOpenState = { open: false, forced: false };
const own: SidebarOpenState = { open: true, forced: false };
const forced: SidebarOpenState = { open: true, forced: true };

test.each<[string, SidebarOpenState, SidebarOpenEvent, SidebarOpenState]>([
  ["collapsed + enter settings opens, forced", closed, { kind: Kind.EnterSettings }, forced],
  ["open + enter settings stays open, not forced", own, { kind: Kind.EnterSettings }, own],
  ["forced + enter settings again changes nothing", forced, { kind: Kind.EnterSettings }, forced],
  ["forced + leave settings collapses again", forced, { kind: Kind.LeaveSettings }, closed],
  ["open (own) + leave settings stays open", own, { kind: Kind.LeaveSettings }, own],
  ["closed + leave settings changes nothing", closed, { kind: Kind.LeaveSettings }, closed],
  ["forced + user closes: respected, nothing to restore", forced, { kind: Kind.UserSet, open: false }, closed],
  ["forced + user keeps open: becomes the person's own", forced, { kind: Kind.UserSet, open: true }, own],
  ["closed + user opens", closed, { kind: Kind.UserSet, open: true }, own],
  ["open + user closes", own, { kind: Kind.UserSet, open: false }, closed],
])("%s", (_name, state, event, expected) => {
  expect(reduceSidebarOpen(state, event)).toEqual(expected);
});

test("user closes inside settings, then leaving does not reopen or close", () => {
  let state = reduceSidebarOpen(closed, { kind: Kind.EnterSettings });
  state = reduceSidebarOpen(state, { kind: Kind.UserSet, open: false });
  expect(reduceSidebarOpen(state, { kind: Kind.LeaveSettings })).toEqual(closed);
  expect(reduceSidebarOpen(state, { kind: Kind.EnterSettings })).toEqual(forced);
});
