import { expect, test } from "bun:test";
import { reduceSplitAction, SplitActionEvent as E, SplitActionPhase as P } from "@agent-harness/app/components/ui/lib/split-action";

test.each([
  [P.Idle, E.Opened, P.MenuOpen],
  [P.MenuOpen, E.Closed, P.Idle],
  [P.MenuOpen, E.Opened, P.MenuOpen],
  [P.Idle, E.Closed, P.Idle],
])("split action %s + %s -> %s", (phase, type, expected) => {
  expect(reduceSplitAction({ phase }, { type }).phase).toBe(expected);
});
