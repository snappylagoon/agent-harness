import { describe, expect, test } from "bun:test";
import { EventType } from "@agent-harness/event-bus";

import { keys } from "../../apps/agent-harness-app/src/client/Query";
import { INVALIDATES } from "../../apps/agent-harness-app/src/features/events/invalidation";
import { LayoutScopeKind, PaneKind } from "../../apps/agent-harness-app/src/features/layout/Constants";
import { defaultLayout, openPane } from "../../apps/agent-harness-app/src/features/layout/Layout";
import { paneKindsAvailable } from "../../apps/agent-harness-app/src/features/layout/PaneHost";
import { projectVisibleTasks, reconcileProjectTasks } from "../../apps/agent-harness-app/src/features/layout/ProjectTasks";
import { projectTasksPaneId } from "../../apps/agent-harness-app/src/features/layout/ProjectTasksIdentity";
import { RowAction, RowKind, rowActions } from "../../apps/agent-harness-app/src/features/sidebar/RowMenu";

describe("Task Board plugin UI availability & placement preservation", () => {
  test("disabling Task Board hides the Tasks pane from dock projection while preserving saved placement for re-enable", () => {
    const scope = { kind: LayoutScopeKind.Project, id: "proj-1" } as const;
    const tasksId = projectTasksPaneId("proj-1");

    // Enabled: canonical Tasks pane is reconciled alongside chat
    let saved = reconcileProjectTasks(openPane(defaultLayout(scope), "chat:1", { kind: PaneKind.Chat, sessionId: "ses-1", title: "Chat" }), true);
    expect(saved.panes[tasksId]?.kind).toBe(PaneKind.Tasks);

    // Disabled: reconcile does not remove saved placement, while dock projection hides Tasks cleanly
    saved = reconcileProjectTasks(saved, false);
    expect(saved.panes[tasksId]?.kind).toBe(PaneKind.Tasks);

    const hidden = projectVisibleTasks(saved, false);
    expect(hidden.panes[tasksId]).toBeUndefined();
    expect(Object.keys(hidden.panes)).toEqual(["chat:1"]);

    // Re-enabled: Tasks pane returns in its saved placement
    const restored = projectVisibleTasks(saved, true);
    expect(restored.panes[tasksId]?.kind).toBe(PaneKind.Tasks);
  });

  test("reconcileProjectTasks does not create a Tasks pane when Task Board is unavailable", () => {
    const scope = { kind: LayoutScopeKind.Project, id: "proj-2" } as const;
    const doc = reconcileProjectTasks(defaultLayout(scope), false);
    expect(Object.values(doc.panes).some((pane) => pane.kind === PaneKind.Tasks)).toBe(false);
  });

  test("paneKindsAvailable and sidebar rowActions gate Tasks on availability", () => {
    expect(paneKindsAvailable({ terminals: false, tasks: true })).toContain(PaneKind.Tasks);
    expect(paneKindsAvailable({ terminals: false, tasks: false })).not.toContain(PaneKind.Tasks);

    expect(rowActions(RowKind.Orchestrator, { dock: true, running: false, unseen: false, tasks: true })).toContain(RowAction.OpenTasks);
    expect(rowActions(RowKind.Orchestrator, { dock: true, running: false, unseen: false, tasks: false })).not.toContain(RowAction.OpenTasks);
  });

  test("PluginEnabled and PluginDisabled events invalidate plugins, ui contributions, and meta info", () => {
    expect(INVALIDATES[EventType.PluginEnabled]).toEqual([keys.commands.plugins, keys.ui.contributions, keys.meta.info]);
    expect(INVALIDATES[EventType.PluginDisabled]).toEqual([keys.commands.plugins, keys.ui.contributions, keys.meta.info]);
  });
});
