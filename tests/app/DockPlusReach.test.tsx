import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { sessionPath } from "@agent-harness/app/features/navigation/Routes";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { RightSidebarEventKind, dispatchRightSidebar, resetRightSidebar } from "@agent-harness/app/features/surfaces/RightSidebarState";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { cleanup, render, waitFor } from "./Dom";

// The "+" of a tab strip sits at the strip's right end, which is also where the right sidebar's toggle is drawn over the strip. The toggle's box is absolutely placed over
// the strip, so it must exist only while the toggle is drawn in it: an empty box still takes the pointer and the "+" under it never gets a click (happy-dom has no hit testing,
// so the test asserts that no empty overlay is left over the strip).

beforeEach(() => { window.history.replaceState(null, "", "#/chats"); resetPluginState(); resetLayouts(); resetRightSidebar(); });
afterEach(() => { cleanup(); resetLayouts(); resetFlags(); resetRightSidebar(); });

async function dockWorld() {
  setFlag("dockEnabled", true);
  const demo = createDemoBackend({ validate: true });
  const project = await demo.client.projects.create({ name: "Project One" });
  const session = (await demo.client.sessions.create({ title: "First project session", project: project.id })).session;
  window.history.replaceState(null, "", `#${sessionPath({ kind: LayoutScopeKind.Project, id: project.id }, session.id)}`);
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Isolated fixture", dispose: () => demo.client.close() }} />);
  await view.findByRole("textbox", { name: "Message" }, { timeout: 10_000 });
  await waitFor(() => expect(view.container.querySelector("[data-dock-plus]")).toBeTruthy(), { timeout: 10_000 });
  return view;
}

describe("the tab strip's \"+\" is reachable", () => {
  test.each([["closed", false], ["open", true]] as const)("right sidebar %s: no empty overlay box is left over the strip's right end", async (_name, open) => {
    const view = await dockWorld();
    if (open) await act(async () => dispatchRightSidebar({ kind: RightSidebarEventKind.Show }));
    const boxes = [...view.container.querySelectorAll("[data-workspace-right-control]")];
    for (const box of boxes) expect(box.querySelector("[data-right-sidebar-toggle]")).toBeTruthy();
  });
});
