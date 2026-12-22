import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";

import { cleanup, fireEvent, releaseDom, render, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetInspect } from "@agent-harness/app/features/inspect/InspectState";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { resetRightSidebar } from "@agent-harness/app/features/surfaces/RightSidebarState";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { resetSession } from "@agent-harness/app/slots/Session";

releaseDom();
setDefaultTimeout(40_000);

beforeAll(async () => {
  await Promise.all([import("@agent-harness/app/screens/chat/ChatScreen"), import("@agent-harness/app/features/layout/DockviewView")]);
}, 60_000);

const WAIT = { timeout: 15_000 };
const reset = (): void => {
  resetPluginState();
  resetLayouts();
  resetRightSidebar();
  resetInspect();
};

beforeEach(() => {
  window.history.replaceState(null, "", "#/chats");
  reset();
});
afterEach(() => {
  cleanup();
  resetSession();
  window.localStorage.clear();
  reset();
});

/** A session of two finished turns, opened with its right sidebar on the Inspect tab. */
async function open() {
  const demo = createDemoBackend({ validate: true });
  const project = await demo.client.projects.create({ name: "Shop", repos: [String.raw`C:\Work\shop-repo`] });
  const { session } = await demo.client.sessions.create({ title: "Pets", project: project.id });
  for (const message of ["remember: the cat is called Tom", "and the dog is called Rex"]) {
    const started = await demo.client.turns.start({ sessionId: session.id, message });
    for await (const _event of demo.client.turns.follow({ sessionId: session.id, turnId: started.turn!.id })) void _event;
  }
  window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
  window.location.hash = `#/projects/${project.id}/sessions/${session.id}`;
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
  const tab = await view.findByRole("tab", { name: "Inspect" }, WAIT);
  fireEvent.click(tab);
  const panel = await view.findByRole("tabpanel", { name: "Inspect" }, WAIT);
  return { view, panel, tab };
}

describe("the Inspect tab", () => {
  test("opens and closes with the other right sidebar tabs", async () => {
    const { view, tab } = await open();
    expect(tab.getAttribute("aria-selected")).toBe("true");
    fireEvent.click(view.getByRole("tab", { name: "Files" }));
    await view.findByRole("tabpanel", { name: "Files" }, WAIT);
    expect(view.queryByRole("tabpanel", { name: "Inspect" })).toBeNull();
  });

  test("the Overview shows the model and its usage row", async () => {
    const { panel } = await open();
    const row = await within(panel).findByText("demo:fast", { selector: "td" }, WAIT);
    expect(row.closest("tr")?.getAttribute("data-model")).toBe("demo:fast");
    expect(within(panel).getByText("Turns").nextElementSibling?.textContent).toBe("2");
  });

  test("the Context section shows the components of the turn and the estimate", async () => {
    const { panel } = await open();
    fireEvent.click(within(panel).getByRole("tab", { name: "Context" }));
    const context = await within(panel).findByTestId("inspect-context", {}, WAIT);
    expect(context.querySelectorAll("[data-slot=context-kinds] tbody tr").length).toBeGreaterThan(0);
    await within(context).findByLabelText("Provider count and estimate", {}, WAIT);
  });

  test.each([["Trace", "inspect-trace"], ["Prompt", "inspect-prompt"]])("the %s section mounts its placeholder", async (name, testId) => {
    const { panel } = await open();
    fireEvent.click(within(panel).getByRole("tab", { name }));
    await within(panel).findByTestId(testId, {}, WAIT);
    expect(within(panel).getByLabelText("Turn")).toBeTruthy();
  });
});
