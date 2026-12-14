import { describe, expect, test } from "bun:test";

import { Axis, LayoutScopeKind, MAX_CHAT_PANES, PaneKind } from "@agent-harness/app/features/layout/Constants";
import { chatPanesToSuspend, defaultLayout, newChatPaneId, openPane, openSessionPane, splitActive } from "@agent-harness/app/features/layout/Layout";
import type { DockTree, LayoutDoc } from "@agent-harness/app/features/layout/Layout";
import { SessionPlacement } from "@agent-harness/app/features/navigation/Routes";
import { SubAgentOpen, subAgentOpenPath } from "@agent-harness/app/features/subagents/OpenPlacement";

// Where a sub-agent row opens its session: the route it takes (table) and what the dock does with that route's placement (the same `splitActive` the
// navigation controller calls for a drop on a pane edge). happy-dom has no layout, so the geometry of the new pane is a real-window check.

const scope = { kind: LayoutScopeKind.Project, id: "p1" } as const;
const lead = openSessionPane(defaultLayout(scope), "lead", { mode: "open-or-activate" });
const AXIS_OF = { [SessionPlacement.Right]: Axis.Row, [SessionPlacement.Below]: Axis.Column } as const;
const shape = (tree: DockTree): unknown => (tree.type === "group" ? tree.tabs : { [tree.direction]: tree.children.map(shape) });

/** What the controller does for `placement`: a new chat pane in a split of the focused group. */
const placed = (doc: LayoutDoc, sessionId: string, placement: keyof typeof AXIS_OF): LayoutDoc =>
  splitActive(doc, AXIS_OF[placement], newChatPaneId(doc, sessionId), { kind: PaneKind.Chat, sessionId });

describe("subAgentOpenPath", () => {
  test.each([
    [SubAgentOpen.Here, "/sessions/s%201"],
    [SubAgentOpen.Right, "/sessions/s%201?placement=right"],
    [SubAgentOpen.Below, "/sessions/s%201?placement=bottom"],
  ])("%s", (open, path) => {
    expect(subAgentOpenPath("s 1", open)).toBe(path);
  });
});

describe("opening a sub-agent in the dock", () => {
  test.each([
    [SessionPlacement.Right, { row: [["chat:lead"], ["chat:kid"]] }],
    [SessionPlacement.Below, { column: [["chat:lead"], ["chat:kid"]] }],
  ] as const)("%s splits the lead's group and focuses the child", (placement, tree) => {
    const next = placed(lead, "kid", placement);
    expect([shape(next.dock), next.active]).toEqual([tree, "chat:kid"]);
  });

  test("a child already open is focused, not split again", () => {
    const two = placed(lead, "kid", SessionPlacement.Right);
    const again = openSessionPane(openPane(two, "chat:lead", two.panes["chat:lead"]!), "kid", { mode: "open-or-activate" });
    expect([Object.keys(again.panes).length, again.active]).toEqual([2, "chat:kid"]);
  });

  test("at the cap of 8 chat panes the split still opens and the oldest hidden view is the one suspended", () => {
    let doc = lead;
    for (let n = 1; n < MAX_CHAT_PANES; n += 1) doc = placed(doc, `k${n}`, SessionPlacement.Right);
    expect(chatPanesToSuspend(doc, [])).toEqual([]);
    const over = placed(doc, "extra", SessionPlacement.Below);
    expect([over.active, chatPanesToSuspend(over, [])]).toEqual(["chat:extra", ["chat:lead"]]);
  });
});
