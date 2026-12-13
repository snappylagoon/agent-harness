import { describe, expect, test } from "bun:test";

import { PaneKind } from "@agent-harness/app/features/layout/Constants";
import { parseLayout } from "@agent-harness/app/features/layout/Layout";
import { syncDock } from "@agent-harness/app/features/layout/PaneHost";

// A restored layout is drawn pane by pane: the library activates a new panel unless told not to, which moved a group to its Tasks tab on every restart.
const scope = { kind: "global", id: "" } as const;
const doc = parseLayout(
  {
    v: 1,
    scope,
    dock: {
      type: "split",
      direction: "row",
      sizes: [0.5, 0.5],
      children: [
        { type: "group", id: "g1", tabs: ["browser", "chat:a"], active: "chat:a" },
        { type: "group", id: "g2", tabs: ["chat:b"], active: "chat:b" },
      ],
    },
    panes: { "browser": { kind: PaneKind.Browser }, "chat:a": { kind: PaneKind.Chat, sessionId: "a" }, "chat:b": { kind: PaneKind.Chat, sessionId: "b" } },
    active: "chat:a",
  },
  scope,
);

describe("syncDock", () => {
  test("a panel that is not its group's active tab is added inactive", () => {
    const added: Record<string, unknown>[] = [];
    const panels = new Map<string, { id: string; api: { setActive(): void } }>();
    const api = {
      panels: [],
      groups: [],
      activePanel: undefined,
      hasMaximizedGroup: () => false,
      getPanel: (id: string) => panels.get(id),
      addPanel(options: { id: string }) {
        added.push(options);
        panels.set(options.id, { id: options.id, api: { setActive: () => undefined } });
      },
      toJSON: () => ({}),
      fromJSON: () => undefined,
    };
    syncDock(api as never, doc);
    expect(Object.fromEntries(added.map((one) => [one["id"], one["inactive"] === true]))).toEqual({ "browser": true, "chat:a": false, "chat:b": false });
  });
});
