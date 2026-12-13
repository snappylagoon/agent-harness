import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { act } from "react";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { getLayout, resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { openAgentSession, resetChatTabs } from "@agent-harness/app/features/tabs/useChatTabs";

import { cleanup, fireEvent, pressTab, render, waitFor, within } from "./Dom";

// The chat tabs of the dock: the dock's tab header is the one tab strip of the main area. An orchestrator chat is its Tasks tab and its chat tab (and the agents
// opened beside them); a pane holds only its content. Registered by `Ui.test.tsx`; the pure rules are in Layout.test.ts.

const tabNames = (container: HTMLElement): string[] => within(container).queryAllByRole("tab").map((tab) => tab.textContent ?? "");

async function openLead() {
  const demo = createDemoBackend({ validate: true });
  const { session } = await demo.client.sessions.create({ title: "Lead", agent: "orchestrator" });
  await demo.client.turns.start({ sessionId: session.id, message: "delegate it" });
  const child = await waitFor(async () => (await demo.client.sessions.delegates({ sessionId: session.id })).items[0]!);
  window.location.hash = `#/sessions/${session.id}`;
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
  return { demo, view, session, child };
}

export function chatTabsTests(): void {
  beforeEach(() => {
    window.location.hash = "";
    window.localStorage.clear();
    resetLayouts();
    setFlag("dockEnabled", true);
  });
  afterEach(() => {
    cleanup();
    resetFlags();
    window.localStorage.clear();
    resetLayouts();
    resetChatTabs();
  });

  describe("chat tabs on the dock", () => {
    test("an orchestrator chat is one tab strip, the dock's: Tasks, then the chat; no strip inside a pane", async () => {
      const { view } = await openLead();
      await waitFor(() => expect(tabNames(view.container)).toEqual(["Tasks", "Lead"]), { timeout: 5000 });
      expect(view.getAllByRole("tablist")).toHaveLength(1);
      expect(view.queryByRole("tablist", { name: "Chat tabs" })).toBeNull();
      expect(view.container.querySelector("[data-pane-id] [role=tablist]")).toBeNull();
    }, 20_000);

    test("the dock carries our theme class and the library's default dark theme class is not applied", async () => {
      const { view } = await openLead();
      await view.findByRole("tablist");
      expect(view.container.querySelectorAll(".dock-theme")).toHaveLength(1);
      expect(view.container.querySelector("[class*=dockview-theme]")).toBeNull();
    }, 20_000);

    test("an agent opened from the sidebar is a third tab of the same strip, and its pane is just the chat", async () => {
      const { view, session, child } = await openLead();
      await waitFor(() => expect(tabNames(view.container)).toEqual(["Tasks", "Lead"]), { timeout: 5000 });
      act(() => {
        openAgentSession(session.id, child.id, "researcher");
      });
      await waitFor(() => expect(within(view.container).getByRole("tab", { name: /Sub-agent/ }).getAttribute("aria-selected")).toBe("true"), { timeout: 5000 });
      expect(tabNames(view.container)).toEqual(["Tasks", "Lead", expect.stringContaining("Sub-agent")]);
      expect(view.getAllByRole("tablist")).toHaveLength(1);
    }, 20_000);

    test("a delegate opened on its own route has its Tasks tab before its chat", async () => {
      const { demo, session, child } = await openLead();
      cleanup();
      resetLayouts();
      window.location.hash = `#/sessions/${child.id}`;
      const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
      await waitFor(() => expect(tabNames(view.container)).toEqual(["Tasks", expect.stringContaining("Sub-agent")]), { timeout: 8000 });
      expect(session.id).not.toBe(child.id);
    }, 30_000);

    test("closing the chat tab in the dock closes its Tasks tab, and the dock is empty", async () => {
      const { view } = await openLead();
      await waitFor(() => expect(tabNames(view.container)).toEqual(["Tasks", "Lead"]), { timeout: 5000 });
      const chat = within(view.container).getByRole("tab", { name: "Lead" });
      fireEvent.click(chat.querySelector(".dv-default-tab-action")!);
      await waitFor(() => expect(view.container.querySelector("[data-dock-empty]")).not.toBeNull(), { timeout: 5000 });
      expect(tabNames(view.container)).toEqual([]);
    }, 20_000);

    test("Tasks without a project says it needs one", async () => {
      const { view } = await openLead();
      const tab = await view.findByRole("tab", { name: "Tasks" });
      pressTab(tab);
      await view.findByText("Tasks need a project");
    }, 20_000);
  });
}
