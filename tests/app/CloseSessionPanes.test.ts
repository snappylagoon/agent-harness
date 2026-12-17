import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { LayoutScopeKind, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { defaultLayout, openSessionPane } from "@agent-harness/app/features/layout/Layout";
import type { LayoutScope } from "@agent-harness/app/features/layout/Layout";
import { closeSessionPanes, getLayout, resetLayouts, setLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";

// An archived session has no tab: closeSessionPanes closes its chat tabs in every layout (global and project) and leaves the others alone.

const GLOBAL: LayoutScope = { kind: LayoutScopeKind.Global, id: "" };
const PROJECT: LayoutScope = { kind: LayoutScopeKind.Project, id: "p1" };
const chatsOf = (scope: LayoutScope): string[] =>
  Object.values(getLayout(scope).panes).flatMap((ref) => (ref.kind === PaneKind.Chat && ref.sessionId !== undefined ? [ref.sessionId] : []));
const seed = (scope: LayoutScope, sessions: readonly string[]): void =>
  setLayout(scope, sessions.reduce((doc, id) => openSessionPane(doc, id, { mode: "open-or-activate" }), defaultLayout(scope)));

beforeEach(() => { resetPluginState(); resetLayouts(); });
afterEach(() => { resetLayouts(); });

describe("closeSessionPanes", () => {
  test.each([
    ["one layout", [["a", "b"], []], ["b"], []],
    ["both layouts", [["a", "b"], ["a", "c"]], ["b"], ["c"]],
    ["a session with no tab", [["b"], ["c"]], ["b"], ["c"]],
  ] as const)("%s", (_name, [inGlobal, inProject], globalLeft, projectLeft) => {
    seed(GLOBAL, inGlobal);
    seed(PROJECT, inProject);
    closeSessionPanes("a");
    expect(chatsOf(GLOBAL)).toEqual([...globalLeft]);
    expect(chatsOf(PROJECT)).toEqual([...projectLeft]);
  });

  test("the active tab moves to a neighbour when the closed one was active", () => {
    seed(GLOBAL, ["a", "b"]);
    closeSessionPanes("b");
    const doc = getLayout(GLOBAL);
    expect(doc.active === null ? null : doc.panes[doc.active]?.sessionId).toBe("a");
  });
});
