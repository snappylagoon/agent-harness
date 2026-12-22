import { afterEach, expect, test } from "bun:test";

import { INSPECT_DEFAULT, InspectEventKind as Kind, InspectSection as Section, dispatchInspect, getInspect, reduceInspect, resetInspect } from "@agent-harness/app/features/inspect/InspectState";
import type { InspectEvent, InspectState } from "@agent-harness/app/features/inspect/InspectState";
import { releaseDom } from "./Dom";

releaseDom();
afterEach(resetInspect);

const trace: InspectState = { section: Section.Trace, turnId: "t1" };

test.each<[string, InspectState, InspectEvent, InspectState]>([
  ["the default is the Overview of the newest turn", INSPECT_DEFAULT, { kind: Kind.SelectSection, section: Section.Overview }, { section: Section.Overview, turnId: null }],
  ["select a section keeps the turn", trace, { kind: Kind.SelectSection, section: Section.Context }, { section: Section.Context, turnId: "t1" }],
  ["select a turn keeps the section", trace, { kind: Kind.SelectTurn, turnId: "t2" }, { section: Section.Trace, turnId: "t2" }],
  ["select no turn goes back to the newest", trace, { kind: Kind.SelectTurn, turnId: null }, { section: Section.Trace, turnId: null }],
])("%s", (_name, state, event, expected) => {
  expect(reduceInspect(state, event)).toEqual(expected);
});

test("an event that changes nothing returns the same state object", () => {
  expect(reduceInspect(trace, { kind: Kind.SelectSection, section: Section.Trace })).toBe(trace);
  expect(reduceInspect(trace, { kind: Kind.SelectTurn, turnId: "t1" })).toBe(trace);
});

test("each session keeps its own choice", () => {
  dispatchInspect("a", { kind: Kind.SelectSection, section: Section.Prompt });
  dispatchInspect("b", { kind: Kind.SelectTurn, turnId: "t9" });
  expect(getInspect("a")).toEqual({ section: Section.Prompt, turnId: null });
  expect(getInspect("b")).toEqual({ section: Section.Overview, turnId: "t9" });
  expect(getInspect("c")).toBe(INSPECT_DEFAULT);
});
