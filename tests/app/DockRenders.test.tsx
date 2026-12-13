import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { openSessionPane } from "@agent-harness/app/features/layout/Layout";
import { resetLayouts, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { sessionPath } from "@agent-harness/app/features/navigation/Routes";
import { renderProbe } from "@agent-harness/app/lib/RenderProbe";
import { cleanup, fireEvent, render, waitFor, within } from "./Dom";

// A regression check on what the dock redraws: with two panes open, what a person does in one place must not redraw the other panes. The count is the number of times a
// pane's function (`pane:<id>`, `PaneHost.tsx`) ran, read through the `renderProbe` seam.

const GLOBAL = { kind: LayoutScopeKind.Global, id: "" } as const;
const counts = new Map<string, number>();
const countOf = (name: string): number => counts.get(name) ?? 0;
const pane = (container: HTMLElement, sessionId: string): HTMLElement => container.querySelector<HTMLElement>(`[data-pane-session="${sessionId}"]`)!;

async function twoPanes() {
  const demo = createDemoBackend({ validate: true, delayMs: 20 });
  const [a, b] = [(await demo.client.sessions.create({ title: "Alpha" })).session.id, (await demo.client.sessions.create({ title: "Beta" })).session.id];
  window.location.hash = `#${sessionPath(GLOBAL,a)}`;
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
  await view.findByRole("textbox", { name: "Message" }, { timeout: 15_000 });
  // the first boot of a run settles (lazy screens, the route's own layout write) before a second pane is added
  await waitFor(() => expect(view.container.querySelectorAll("[data-pane-id]")).toHaveLength(1), { timeout: 15_000 });
  await new Promise((resolve) => setTimeout(resolve, 500));
  updateLayout(GLOBAL, (doc) => openSessionPane(doc, b, { mode: "beside" }));
  await waitFor(() => expect(view.container.querySelectorAll("[data-pane-id]")).toHaveLength(2), { timeout: 15_000 });
  return { demo, view, a, b };
}

describe("what the dock redraws", () => {
  beforeEach(() => {
    window.location.hash = "";
    resetPluginState();
    resetLayouts();
    setFlag("dockEnabled", true);
    counts.clear();
    renderProbe.on = (name) => void counts.set(name, countOf(name) + 1);
  });
  afterEach(() => {
    renderProbe.on = null;
    cleanup();
    resetFlags();
    resetPluginState();
    resetLayouts();
    resetSessionFeeds();
  });

  test.each([
    ["resizing the sidebar", "resize"],
    ["typing in the composer of one pane", "type"],
  ] as const)("%s redraws no pane while both stream", async (_name, action) => {
    const { demo, view, a, b } = await twoPanes();
    await demo.client.turns.start({ sessionId: a, message: "alpha words here" });
    await demo.client.turns.start({ sessionId: b, message: "beta words here" });
    await waitFor(() => expect(pane(view.container, b).textContent).toContain("beta words"), { timeout: 4000 });
    // the streaming goes on while the person acts; only what the pane function does (not the stream inside a chat) is counted
    const before = new Map(counts);
    if (action === "type") {
      const box = within(pane(view.container, a)).getByRole("textbox", { name: "Message" });
      for (const text of ["h", "he", "hel", "hell", "hello"]) {
        fireEvent.change(box, { target: { value: text } });
      }
      expect((box as HTMLTextAreaElement).value).toBe("hello");
    } else {
      const rail = document.querySelector<HTMLElement>("[data-slot=sidebar-rail]")!;
      fireEvent.pointerDown(rail, { clientX: 256, button: 0, pointerId: 1 });
      for (const x of [270, 290, 310, 330]) {
        fireEvent.pointerMove(rail, { clientX: x, pointerId: 1 });
      }
      fireEvent.pointerUp(rail, { clientX: 330, pointerId: 1 });
    }
    // the seam sees a change of the layout: a press on the other pane moves focus, and the panes do redraw (so zero above is a count, not a blind probe)
    const redrawn = [...counts].filter(([name, n]) => name.startsWith("pane:") && n !== (before.get(name) ?? 0)).map(([name]) => name);
    expect(redrawn).toEqual([]);
  }, 30_000);
  test("control: focusing the other pane redraws the panes (the probe sees a real change)", async () => {
    const { view, a } = await twoPanes();
    const before = new Map(counts);
    fireEvent.pointerDown(pane(view.container, a));
    await waitFor(() => expect(window.location.hash).toBe(`#${sessionPath(GLOBAL,a)}`));
    expect([...counts].filter(([name, n]) => name.startsWith("pane:") && n > (before.get(name) ?? 0)).length).toBeGreaterThan(0);
  }, 30_000);
});
