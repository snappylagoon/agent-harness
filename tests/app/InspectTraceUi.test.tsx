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

/** A session whose newest turn used a tool (two model calls, three tool calls), opened on the Trace section. */
async function open() {
  const demo = createDemoBackend({ validate: true });
  const project = await demo.client.projects.create({ name: "Shop", repos: [String.raw`C:\Work\shop-repo`] });
  const { session } = await demo.client.sessions.create({ title: "Pets", project: project.id });
  for (const message of ["remember: the cat is called Tom", "use the tool to look it up"]) {
    const started = await demo.client.turns.start({ sessionId: session.id, message });
    for await (const _event of demo.client.turns.follow({ sessionId: session.id, turnId: started.turn!.id })) void _event;
  }
  window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
  window.location.hash = `#/projects/${project.id}/sessions/${session.id}`;
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
  fireEvent.click(await view.findByRole("tab", { name: "Inspect" }, WAIT));
  const panel = await view.findByRole("tabpanel", { name: "Inspect" }, WAIT);
  fireEvent.click(within(panel).getByRole("tab", { name: "Trace" }));
  const trace = await within(panel).findByTestId("inspect-trace", {}, WAIT);
  return { view, panel, trace };
}

describe("the Trace section", () => {
  test("shows the newest turn with two model calls and three tool calls", async () => {
    const { trace } = await open();
    await within(trace).findAllByTestId("inspect-trace-step", {}, WAIT);
    expect(within(trace).getAllByTestId("inspect-trace-step").length).toBe(2);
    expect(within(trace).getAllByRole("img", { name: /^Model call/ }).length).toBe(2);
    expect(within(trace).getAllByRole("img", { name: /^Tool call/ }).length).toBe(3);
  });

  test("shows the total by category and the calls beside the steps", async () => {
    const { trace } = await open();
    await within(trace).findAllByTestId("inspect-trace-call", {}, WAIT);
    expect(within(trace).getAllByTestId("inspect-trace-call").map((row) => row.getAttribute("data-category"))).toEqual(["context", "memory", "embeddings"]);
    expect([...trace.querySelectorAll("[data-cost-line]")].map((line) => line.getAttribute("data-cost-line"))).toEqual(["model", "context", "context.memory_recall", "memory", "embeddings", "embeddings.messages"]);
  });

  test("marks the one prompt change", async () => {
    const { trace } = await open();
    await within(trace).findAllByTestId("inspect-trace-step", {}, WAIT);
    const marked = within(trace).getAllByText("Prompt changed");
    expect(marked.length).toBe(1);
    expect(marked[0]!.closest("[data-testid=inspect-trace-step]")?.getAttribute("data-step")).toBe("2");
  });

  test("Show raw opens the record of that step as JSON", async () => {
    const { trace } = await open();
    const rows = await within(trace).findAllByTestId("inspect-trace-step", {}, WAIT);
    fireEvent.click(within(rows[1]!).getByRole("button", { name: "Show raw step 2" }));
    const dialog = await within(document.body).findByRole("dialog", {}, WAIT);
    const text = dialog.querySelector("pre[data-language=json]")?.textContent ?? "";
    expect(JSON.parse(text)).toMatchObject({ step: 2, stopReason: "end_turn" });
  });
});
