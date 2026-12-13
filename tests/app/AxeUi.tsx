import { afterEach, describe, expect, test } from "bun:test";
import axe from "axe-core";

import { App } from "@agent-harness/app/App";
import { SEGMENT_KEY, SidebarSegment, markSegmentChosen, resetSidebarSegment } from "@agent-harness/app/features/sidebar/CurrentProject";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetCurrentProject } from "@agent-harness/app/features/sidebar/CurrentProject";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { openSessionPane } from "@agent-harness/app/features/layout/Layout";
import { resetLayouts, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";

import { cleanup, fireEvent, pressTab, render, waitFor, within } from "./Dom";

// Accessibility of every screen on the demo world, checked by axe-core (WCAG 2 A and AA rules). happy-dom has no layout and no stylesheet, so
// the colour contrast rule cannot run here: it is checked by eye on screenshots (docs/APP.md, "Visual and accessibility pass").

async function seeded(): Promise<{ demo: ReturnType<typeof createDemoBackend>; connection: Connection; sessionId: string; fileId: string; turnId: string }> {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  const { session } = await demo.client.sessions.create({ title: "Pets" });
  const started = await demo.client.turns.start({ sessionId: session.id, message: "remember: the cat is called Tom" });
  const turnId = started.turn!.id;
  for await (const _event of demo.client.turns.follow({ sessionId: session.id, turnId })) {
    void _event;
  }
  await demo.client.turns.start({ sessionId: session.id, message: "approve this note" }); // left waiting: the chat and the queue show an approval
  await waitFor(async () => expect((await demo.client.approvals.waiting({})).items).toHaveLength(1), { timeout: 2000 });
  const file = await demo.client.files.attach({ sessionId: session.id, name: "zoo.txt" }, "lions\fgiraffes", { contentType: "text/plain" });
  await waitFor(async () => expect((await demo.client.files.get({ fileId: file.id })).ingestState).toBe("ready"), { timeout: 2000 });
  return { demo, connection, sessionId: session.id, fileId: file.id, turnId };
}

export function axeTests(): void {
  describe("accessibility (axe-core)", () => {
    afterEach(() => {
      cleanup();
      window.localStorage.removeItem(SEGMENT_KEY);
      resetSidebarSegment();
    });

    test.each([
      ["sessions", (_s: { sessionId: string; fileId: string; turnId: string }) => "#/sessions", "Pets"],
      ["all sessions", () => "#/sessions/all", "Pets"],
      ["chat", (s: { sessionId: string; fileId: string; turnId: string }) => `#/sessions/${s.sessionId}`, "Remember for"],
      ["attachments", (s: { sessionId: string; fileId: string; turnId: string }) => `#/attachments?session=${s.sessionId}`, "zoo.txt"],
      ["file", (s: { sessionId: string; fileId: string; turnId: string }) => `#/files/${s.fileId}?unit=0`, "lions"],
      ["search", () => "#/search", "Search"],
      ["memory", (s: { sessionId: string; fileId: string; turnId: string }) => `#/memory?session=${s.sessionId}`, "the cat is called Tom"],
      ["models", () => "#/models", "Models and prices"],
      ["settings", () => "#/settings", "Storage"],
      ["settings sessions", () => "#/settings", "Storage"],
      ["settings models", () => "#/settings?tab=models", "Add model"],
      ["settings providers", () => "#/settings?tab=models&view=providers", "Add provider"],
      ["settings provider models", () => "#/settings?tab=models&view=provider_models", "Add provider model"],
      ["memory labels", (s: { sessionId: string; fileId: string; turnId: string }) => `#/memory?session=${s.sessionId}&tab=labels`, "Add label"],
      ["trace", (s: { sessionId: string; fileId: string; turnId: string }) => `#/traces/${s.sessionId}/${s.turnId}`, "Trace lines"],
      ["settings extensions", () => "#/settings?tab=extensions", "Built-in"],
      ["plugin panel", () => "#/x/demo-ui/panel", "Seats"],
      ["plugin settings tab", () => "#/settings?tab=demo-ui%2Fsettings", "Demo plugin"],
    ])("the %s screen has no violation", async (name, hash, ready) => {
      const world = await seeded();
      window.location.hash = hash(world);
      const view = render(<App connection={world.connection} />);
      await waitFor(() => view.getAllByText(ready, { exact: false }), { timeout: 3000 });
      if (name === "settings sessions") {
        fireEvent.click(view.getByRole("tab", { name: "Sessions" }));
        await waitFor(() => view.getByRole("region", { name: "Limits" }));
      }
      if (name === "models") {
        await waitFor(() => expect(view.container.querySelector("[data-slot=chart]")).not.toBeNull(), { timeout: 3000 }); // the charts are a lazy chunk
      }
      const results = await axe.run(view.container, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test.each([
      ["the project board", false, "board"],
      ["the project board as a list", false, "list"],
      ["the chat with its Tasks tab shown", true, "board"],
    ])("%s has no violation", async (_name, inChat, tasksView) => {
      const world = await seeded();
      const project = await world.connection.client.projects.create({ name: "Shop", repos: [String.raw`C:\Work\shop-git`] });
      const { session } = await world.connection.client.sessions.create({ title: "In shop", project: project.id, agent: "orchestrator" });
      await world.connection.client.issues.create({ title: "Fix the cart", sessionId: session.id });
      window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
      window.localStorage.setItem("agent-harness-app.tasks.view", tasksView);
      resetCurrentProject();
      window.location.hash = inChat ? `#/sessions/${session.id}` : "#/board";
      const view = render(<App connection={world.connection} />);
      if (inChat) {
        pressTab(await view.findByRole("tab", { name: /^Tasks/ }));
      }
      await waitFor(() => view.getAllByText("Fix the cart"), { timeout: 3000 });
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      window.localStorage.clear();
      resetCurrentProject();
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("the chat with the right sidebar (two tabs) and a floating widget has no violation", async () => {
      const world = await seeded();
      const panel = (id: string, slot: string, title: string, extra: Record<string, unknown> = {}) => ({ id: `demo-ui/${id}`, owner: "demo-ui", entry: { slot, order: 1, kind: "panel", title, blocks: [{ kind: "markdown", text: `${title} body` }], ...extra } });
      world.demo.setUi([panel("notes", "app.sidebar.right", "Notes"), panel("todo", "app.sidebar.right", "Todo"), panel("clock", "app.floating", "Clock", { default_position: { x: 40, y: 60 }, width: 200 })]);
      window.location.hash = `#/sessions/${world.sessionId}`;
      const view = render(<App connection={world.connection} />);
      await waitFor(() => view.getByText("Notes body"), { timeout: 3000 });
      await waitFor(() => view.getByText("Clock body"), { timeout: 3000 });
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("an agent's session with its Back button has no violation", async () => {
      const world = await seeded();
      const { session } = await world.connection.client.sessions.create({ title: "Lead chat" });
      await world.connection.client.turns.start({ sessionId: session.id, message: "delegate it" });
      const child = await waitFor(async () => (await world.connection.client.sessions.delegates({ sessionId: session.id })).items[0]!, { timeout: 3000 });
      window.location.hash = `#/sessions/${child.id}`;
      const view = render(<App connection={world.connection} />);
      await view.findByRole("button", { name: "Back to Lead chat" });
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("a chat with a delegate's result row has no violation", async () => {
      const world = await seeded();
      const { session } = await world.connection.client.sessions.create({ title: "Lead chat" });
      await world.connection.client.turns.start({ sessionId: session.id, message: "delegate and report" });
      await waitFor(async () => expect((await world.connection.client.sessions.transcript({ sessionId: session.id })).items).toHaveLength(2), { timeout: 5000 });
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<App connection={world.connection} />);
      await waitFor(() => expect(view.container.querySelector("[data-slot=subagent-group][data-kind=reported]")).not.toBeNull(), { timeout: 8000 });
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    }, 20000);

    test("the sidebar's bottom row with the Options menu open has no violation", async () => {
      const world = await seeded();
      window.location.hash = "#/sessions";
      const view = render(<App connection={world.connection} />);
      fireEvent.click(await view.findByRole("button", { name: "Options" }));
      await waitFor(() => within(document.body).getAllByRole("menuitem"));
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("the sidebar's Chats and Agents panes with their separator have no violation", async () => {
      window.localStorage.setItem(SEGMENT_KEY, SidebarSegment.Projects);
      resetSidebarSegment();
      markSegmentChosen(); // the open chat has no project: without this the scope would follow it to the Chats segment
      const world = await seeded();
      window.location.hash = `#/sessions/${world.sessionId}`;
      const view = render(<App connection={world.connection} />);
      const panes = await waitFor(() => view.getByRole("separator", { name: "Resize the Chats and Agents panes" }));
      expect(panes.getAttribute("aria-valuenow")).not.toBeNull();
      const sidebar = document.querySelector("[data-slot=sidebar-panes]")!;
      const results = await axe.run(sidebar, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("the Agents pane with its state filter popup open has no violation", async () => {
      window.localStorage.setItem(SEGMENT_KEY, SidebarSegment.Projects);
      resetSidebarSegment();
      markSegmentChosen();
      const world = await seeded();
      window.location.hash = `#/sessions/${world.sessionId}`;
      const view = render(<App connection={world.connection} />);
      fireEvent.click(await view.findByRole("button", { name: "Filter agents" }));
      await waitFor(() => within(document.body).getByRole("checkbox", { name: /^Working/ }));
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("the composer's + menu, open on its Attachments sub-menu, has no violation (the running composer is the chat screen above)", async () => {
      const world = await seeded();
      window.location.hash = `#/sessions/${world.sessionId}`;
      const view = render(<App connection={world.connection} />);
      fireEvent.click(await view.findByRole("button", { name: "Add" }));
      fireEvent.click(await waitFor(() => within(document.body).getByRole("menuitem", { name: "Attachments" })));
      await waitFor(() => within(document.body).getByRole("menuitem", { name: "Attach files…" }));
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("the composer's permission menu (icon-only trigger, check on the selected row) has no violation", async () => {
      const world = await seeded();
      window.location.hash = `#/sessions/${world.sessionId}`;
      const view = render(<App connection={world.connection} />);
      fireEvent.click(await view.findByRole("button", { name: /^Permissions:/ }));
      await waitFor(() => within(document.body).getAllByRole("menuitemradio"));
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test.each([
      ["the / picker", "/", "listbox"],
      ["the $ picker", "$p", "listbox"],
      ["the + menu's Commands list", "", "Commands"],
    ])("%s has no violation", async (name, text, shown) => {
      const loaded = { Commands: "Built in" } as Record<string, string>;
      const world = await seeded();
      window.location.hash = `#/sessions/${world.sessionId}`;
      const view = render(<App connection={world.connection} />);
      const box = await view.findByLabelText("Message");
      if (text !== "") {
        fireEvent.change(box, { target: { value: text } });
        await waitFor(() => within(document.body).getAllByRole(shown));
        await waitFor(() => within(document.body).getAllByRole("option"));
      } else {
        fireEvent.click(await view.findByRole("button", { name: "Add" }));
        fireEvent.click(await waitFor(() => within(document.body).getByRole("menuitem", { name: new RegExp(`^${shown}`) })));
        await waitFor(() => within(document.body).getByText(loaded[shown]!), { timeout: 3000 });
      }
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(`${name}: ${results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)}`).toBe(`${name}: `);
    });

    test("the confirm dialog of a command has no violation", async () => {
      const world = await seeded();
      window.location.hash = `#/sessions/${world.sessionId}`;
      const view = render(<App connection={world.connection} />);
      const box = await view.findByLabelText("Message");
      fireEvent.change(box, { target: { value: "/archive" } });
      fireEvent.keyDown(box, { key: "Enter" });
      await waitFor(() => within(document.body).getByRole("alertdialog", { name: "Run /archive?" }));
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test.each([
      ["the open queue menu", false],
      ["the composer editing a queued message", true],
    ])("%s has no violation", async (_name, editing) => {
      const world = await seeded();
      await world.connection.client.turns.start({ sessionId: world.sessionId, message: "queued for later" });
      window.location.hash = `#/sessions/${world.sessionId}`;
      const view = render(<App connection={world.connection} />);
      fireEvent.click(await view.findByRole("button", { name: "Queue (1)" }));
      const menu = await waitFor(() => within(document.body).getByRole("dialog", { name: "Queue" }));
      if (editing) {
        fireEvent.click(await within(menu).findByRole("button", { name: "Edit message" }));
        await view.findByRole("button", { name: "Save edit" });
      }
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test.each([
      ["session settings", "Session settings"],
      ["attachments", "Attachments"],
      ["rename", "Rename session"],
    ])("the %s dialog has no violation", async (name, title) => {
      const world = await seeded();
      window.location.hash = `#/sessions/${world.sessionId}`;
      const view = render(<App connection={world.connection} />);
      if (name === "rename") {
        fireEvent.click(await waitFor(() => view.getAllByLabelText("More options for Pets")[0]!));
        fireEvent.click(await waitFor(() => within(document.body).getByRole("menuitem", { name: "Rename" })));
      } else {
        fireEvent.click(await view.findByRole("button", { name: name === "attachments" ? /^Attachments/ : "Session settings" }));
      }
      const dialog = await waitFor(() => within(document.body).getByRole("dialog", { name: title }));
      if (name === "attachments") {
        await within(dialog).findByText("zoo.txt");
      } else if (name !== "rename") {
        await within(dialog).findByRole("region", { name: "Usage and context" });
      }
      const results = await axe.run(dialog, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("the split chat (dock on, two panes) has no violation", async () => {
      const world = await seeded();
      const { session: other } = await world.connection.client.sessions.create({ title: "Second" });
      setFlag("dockEnabled", true);
      try {
        window.location.hash = `#/sessions/${world.sessionId}`;
        const view = render(<App connection={world.connection} />);
        await waitFor(() => expect(view.container.querySelectorAll("[data-pane-id]")).toHaveLength(1), { timeout: 3000 });
        updateLayout({ kind: LayoutScopeKind.Global, id: "" }, (doc) => openSessionPane(doc, other.id, { mode: "beside" }));
        await waitFor(() => expect(view.container.querySelectorAll("[data-pane-id]")).toHaveLength(2), { timeout: 3000 });
        const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
        expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
      } finally {
        cleanup();
        resetFlags();
        window.localStorage.clear();
        resetLayouts();
        resetSessionFeeds();
      }
    });

    test.each([
      ["the Layout submenu of the dock + menu, open", "menu"],
      ["the save layout dialog", "dialog"],
    ] as const)("%s has no violation", async (_name, surface) => {
      const world = await seeded();
      const { session: other } = await world.connection.client.sessions.create({ title: "Second" });
      setFlag("dockEnabled", true);
      try {
        window.location.hash = `#/sessions/${world.sessionId}`;
        const view = render(<App connection={world.connection} />);
        await waitFor(() => expect(view.container.querySelectorAll("[data-pane-id]")).toHaveLength(1), { timeout: 3000 });
        await new Promise((resolve) => setTimeout(resolve, 500)); // the first boot of a run settles (its own layout write) before a pane is added
        updateLayout({ kind: LayoutScopeKind.Global, id: "" }, (doc) => openSessionPane(doc, other.id, { mode: "beside" }));
        await waitFor(() => expect(view.container.querySelectorAll("[data-pane-id]")).toHaveLength(2), { timeout: 3000 });
        if (surface === "menu") {
          fireEvent.click((await view.findAllByRole("button", { name: "Open a pane" }, { timeout: 3000 }))[0]!);
          fireEvent.click(await within(document.body).findByRole("menuitem", { name: "Layout" }));
          await within(document.body).findByRole("menuitem", { name: "tiled" });
        } else {
          fireEvent.keyDown(window, { key: "k", ctrlKey: true });
          const palette = await waitFor(() => view.getByRole("dialog", { name: "Command palette" }));
          fireEvent.click(within(palette).getByText("Layout: save as ..."));
          await waitFor(() => view.getByRole("dialog", { name: "Save layout as" }));
        }
        const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
        expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
      } finally {
        cleanup();
        resetFlags();
        window.localStorage.clear();
        resetLayouts();
        resetSessionFeeds();
      }
    });

    test("the dock + menu, open, has no violation", async () => {
      const world = await seeded();
      setFlag("dockEnabled", true);
      try {
        window.location.hash = `#/sessions/${world.sessionId}`;
        const view = render(<App connection={world.connection} />);
        await waitFor(() => expect(view.container.querySelectorAll("[data-pane-id]")).toHaveLength(1), { timeout: 3000 });
        fireEvent.click(await view.findByRole("button", { name: "Open a pane" }, { timeout: 3000 }));
        await waitFor(() => within(document.body).getByRole("menu"));
        const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
        expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
      } finally {
        cleanup();
        resetFlags();
        window.localStorage.clear();
        resetLayouts();
        resetSessionFeeds();
      }
    });
  });
}
