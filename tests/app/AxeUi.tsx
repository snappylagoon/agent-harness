import { afterEach, describe, expect, test } from "bun:test";
import axe from "axe-core";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { openSessionPane } from "@agent-harness/app/features/layout/Layout";
import { resetLayouts, updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { IssueLinkRole } from "@agent-harness/core/Issues";

import { cleanup, fireEvent, pressTab, render, waitFor, within } from "./Dom";


const FOCUS_GUARD = "data-base-ui-focus-guard";

async function runAxe(root: Element): Promise<axe.AxeResults> {
  const results = await axe.run(root, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
  const violations = results.violations
    .map((violation) => ({ ...violation, nodes: violation.nodes.filter((node) => !node.html.includes(FOCUS_GUARD)) }))
    .filter((violation) => violation.nodes.length > 0);
  return { ...results, violations };
}

async function seeded(): Promise<{ demo: ReturnType<typeof createDemoBackend>; connection: Connection; sessionId: string; fileId: string; turnId: string }> {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  const { session } = await demo.client.sessions.create({ title: "Pets" });
  const started = await demo.client.turns.start({ sessionId: session.id, message: "remember: the cat is called Tom" });
  const turnId = started.turn!.id;
  for await (const _event of demo.client.turns.follow({ sessionId: session.id, turnId })) {
    void _event;
  }
  await demo.client.turns.start({ sessionId: session.id, message: "approve this note" });
  await waitFor(async () => expect((await demo.client.approvals.waiting({})).items).toHaveLength(1), { timeout: 2000 });
  const file = await demo.client.files.attach({ sessionId: session.id, name: "zoo.txt" }, "lions\fgiraffes", { contentType: "text/plain" });
  await waitFor(async () => expect((await demo.client.files.get({ fileId: file.id })).ingestState).toBe("ready"), { timeout: 2000 });
  return { demo, connection, sessionId: session.id, fileId: file.id, turnId };
}

export function axeTests(): void {
  describe("accessibility (axe-core)", () => {
    afterEach(() => {
      cleanup();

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
      ["settings storage", () => "#/settings?tab=storage", "Inventory preview"],
      ["settings models", () => "#/settings?tab=models", "Add model"],
      ["settings providers", () => "#/settings?tab=models&view=providers", "Add provider"],
      ["settings provider models", () => "#/settings?tab=models&view=provider_models", "Add provider model"],
      ["memory labels", (s: { sessionId: string; fileId: string; turnId: string }) => `#/memory?session=${s.sessionId}&tab=labels`, "Add label"],
      ["trace", (s: { sessionId: string; fileId: string; turnId: string }) => `#/traces/${s.sessionId}/${s.turnId}`, "Trace lines"],
      ["settings core plugins", () => "#/settings?tab=core-plugins", "Plugins that ship with the host:"],
      ["settings community plugins", () => "#/settings?tab=community-plugins", "Installed and community plugins:"],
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
        await waitFor(() => expect(view.container.querySelector("[data-slot=chart]")).not.toBeNull(), { timeout: 3000 });
      }
      const results = await runAxe(view.container);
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
      window.location.hash = inChat ? `#/projects/${project.id}/sessions/${session.id}` : `#/projects/${project.id}`;
      const view = render(<App connection={world.connection} />);
      if (inChat) {
        pressTab(await view.findByRole("tab", { name: /^Tasks/ }));
      }
      await waitFor(() => view.getAllByText("Fix the cart"), { timeout: 3000 });
      const results = await runAxe(document.body);
      window.localStorage.clear();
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
      const results = await runAxe(document.body);
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test.each(["Overview", "Context"])("the Inspect tab on its %s section has no violation", async (section) => {
      const world = await seeded();
      try {
        const project = await world.connection.client.projects.create({ name: "Axe shop", repos: [String.raw`C:\Work\axe-git`] });
        const { session } = await world.connection.client.sessions.create({ title: "Inspected", project: project.id });
        const started = await world.connection.client.turns.start({ sessionId: session.id, message: "remember: the dog is called Rex" });
        for await (const _event of world.connection.client.turns.follow({ sessionId: session.id, turnId: started.turn!.id })) void _event;
        window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
        window.location.hash = `#/projects/${project.id}/sessions/${session.id}`;
        const view = render(<App connection={world.connection} />);
        fireEvent.click(await view.findByRole("tab", { name: "Inspect" }, { timeout: 3000 }));
        const panel = await view.findByRole("tabpanel", { name: "Inspect" }, { timeout: 3000 });
        fireEvent.click(within(panel).getByRole("tab", { name: section }));
        await within(panel).findByTestId(`inspect-${section.toLowerCase()}`, {}, { timeout: 3000 });
        const results = await runAxe(document.body);
        expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
      } finally {
        cleanup();
        window.localStorage.clear();
      }
    });

    test("an agent's session with its Back button has no violation", async () => {
      const world = await seeded();
      const { session } = await world.connection.client.sessions.create({ title: "Lead chat" });
      await world.connection.client.turns.start({ sessionId: session.id, message: "delegate it" });
      const child = await waitFor(async () => (await world.connection.client.sessions.subagents({ sessionId: session.id })).items[0]!, { timeout: 3000 });
      window.location.hash = `#/sessions/${child.id}`;
      const view = render(<App connection={world.connection} />);
      await view.findByRole("button", { name: "Back to Lead chat" });
      const results = await runAxe(document.body);
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("a chat with a delegate's result row has no violation", async () => {
      const world = await seeded();
      const { session } = await world.connection.client.sessions.create({ title: "Lead chat" });
      await world.connection.client.turns.start({ sessionId: session.id, message: "delegate and report" });
      await waitFor(async () => expect((await world.connection.client.sessions.transcript({ sessionId: session.id })).items).toHaveLength(2), { timeout: 5000 });
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<App connection={world.connection} />);
      await waitFor(() => expect(view.container.querySelector("[data-slot=subagent-row][data-merged]")).not.toBeNull(), { timeout: 8000 });
      const results = await runAxe(document.body);
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    }, 20000);

    test("the shell gear menu open has no violation", async () => {
      const world = await seeded();
      window.location.hash = "#/sessions";
      const view = render(<App connection={world.connection} />);
      fireEvent.click(await view.findByRole("button", { name: "Settings" }));
      await waitFor(() => within(document.body).getAllByRole("menuitem"));
      const results = await runAxe(document.body);
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("a sidebar row's context menu, open, has no violation", async () => {
      const world = await seeded();
      window.location.hash = "#/sessions";
      const view = render(<App connection={world.connection} />);
      fireEvent.contextMenu((await view.findByText("Pets")).closest("a")!, { clientX: 40, clientY: 60 });
      await waitFor(() => within(document.body).getAllByRole("menuitem"));
      const results = await runAxe(document.body);
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("the composer's + menu, open on its Attachments sub-menu, has no violation (the running composer is the chat screen above)", async () => {
      const world = await seeded();
      window.location.hash = `#/sessions/${world.sessionId}`;
      const view = render(<App connection={world.connection} />);
      fireEvent.click(await view.findByRole("button", { name: "Add" }));
      fireEvent.click(await waitFor(() => within(document.body).getByRole("menuitem", { name: "Attachments" })));
      await waitFor(() => within(document.body).getByRole("menuitem", { name: "Attach files…" }));
      const results = await runAxe(document.body);
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("the composer's permission menu (icon-only trigger, check on the selected row) has no violation", async () => {
      const world = await seeded();
      window.location.hash = `#/sessions/${world.sessionId}`;
      const view = render(<App connection={world.connection} />);
      fireEvent.click(await view.findByRole("button", { name: /^Permissions:/ }));
      await waitFor(() => within(document.body).getAllByRole("menuitemradio"));
      const results = await runAxe(document.body);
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
      const results = await runAxe(document.body);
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
      const results = await runAxe(document.body);
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test.each([
      ["the floating queue menu", false],
      ["the composer editing a queued message", true],
    ])("%s has no violation", async (_name, editing) => {
      const world = await seeded();
      await world.connection.client.turns.start({ sessionId: world.sessionId, message: "queued for later" });
      window.location.hash = `#/sessions/${world.sessionId}`;
      const view = render(<App connection={world.connection} />);
      await view.findByRole("button", { name: "Queued messages (1)" });
      const menu = await waitFor(() => within(document.body).getByRole("region", { name: "Queued messages" }));
      if (editing) {
        fireEvent.click(await within(menu).findByRole("button", { name: "Edit message" }));
        await view.findByRole("button", { name: "Save edit" });
      }
      const results = await runAxe(document.body);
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
      const results = await runAxe(dialog);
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
        const results = await runAxe(document.body);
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
        await new Promise((resolve) => setTimeout(resolve, 500));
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
        const results = await runAxe(document.body);
        expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
      } finally {
        cleanup();
        resetFlags();
        window.localStorage.clear();
        resetLayouts();
        resetSessionFeeds();
      }
    });

    test("the task dialog with a Links section has no violation", async () => {
      const world = await seeded();
      try {
        const project = await world.demo.client.projects.create({ name: "Axe shop", repos: [String.raw`C:\Work\axe-git`] });
        window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
        const task = await world.demo.client.issues.create({ title: "Linked task", projectId: project.id });
        world.demo.linkIssue(task.id, { role: IssueLinkRole.Origin, sessionId: world.sessionId, turnId: world.turnId, jobId: null, agentRef: null });
        world.demo.linkIssue(task.id, { role: IssueLinkRole.Worker, sessionId: world.sessionId, turnId: world.turnId, jobId: null, agentRef: "builder" });
        window.location.hash = `#/projects/${project.id}`;
        render(<App connection={world.connection} />);
        fireEvent.click(await within(document.body).findByRole("button", { name: /Linked task/ }));
        const dialog = await waitFor(() => within(document.body).getByRole("dialog"));
        await within(dialog).findByRole("button", { name: "Worked by builder" });
        const results = await runAxe(document.body);
        expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
      } finally {
        cleanup();
        window.localStorage.clear();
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
        const results = await runAxe(document.body);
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
