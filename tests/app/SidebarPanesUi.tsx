import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { SEGMENT_KEY, SidebarSegment, markSegmentChosen, resetCurrentProject, resetSidebarSegment } from "@agent-harness/app/features/sidebar/CurrentProject";
import { SPLIT_DEFAULT, SPLIT_KEY, SPLIT_STEP } from "@agent-harness/app/components/ui/lib/split-size";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The sidebar frame: the Chats | Projects toggle (Agents and the project selector are only in Projects), the Chats pane follows the selected project, New chat makes the chat in it, the splitter between the Chats and Agents
// panes (keys, double click, the stored share) and the mobile stack. Registered by `Ui.test.tsx`, which owns the one DOM.

const GIT = String.raw`C:\Work\shop-git`;
const SEPARATOR = "Resize the Chats and Agents panes";

const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

const open = (connection = demoConnection()) => {
  window.location.hash = "#/models";
  return { view: render(<App connection={connection} />), connection };
};

const sidebar = (): HTMLElement => document.querySelector<HTMLElement>("[data-slot=sidebar]")!;
const body = () => within(document.body);

/** Pick a project in the selector, whatever is selected now. */
async function pick(name: string): Promise<void> {
  fireEvent.click(await within(sidebar()).findByRole("button", { name: /^Project:/ }));
  fireEvent.click(await waitFor(() => body().getByRole("menuitem", { name })));
  await waitFor(() => within(sidebar()).getByRole("button", { name: `Project: ${name}` }));
}

/** Give the panes column a height: happy-dom has no layout, so the bounds of the splitter would be the default only. */
const giveHeight = (): void => {
  document.querySelector<HTMLElement>("[data-slot=sidebar-panes]")!.getBoundingClientRect = () => ({ height: 600, top: 0, bottom: 600, left: 0, right: 200, width: 200, x: 0, y: 0, toJSON: () => ({}) });
};

export function sidebarPanesTests(): void {
  beforeEach(() => {
    window.localStorage.clear();
    window.location.hash = "";
    resetSidebarSegment();
  });
  afterEach(() => {
    cleanup();
    resetCurrentProject();
    resetSidebarSegment();
  });

  /** Open the Projects segment before the app renders (the segment is remembered). */
  const inProjects = (): void => {
    window.localStorage.setItem(SEGMENT_KEY, SidebarSegment.Projects);
    resetSidebarSegment();
  };

  describe("Chats | Projects toggle", () => {
    test("Chats shows the chats with no project and no Agents pane or project selector; Projects shows both", async () => {
      const connection = demoConnection();
      const project = await connection.client.projects.create({ name: "Shop", repos: [GIT] });
      await connection.client.sessions.create({ title: "In shop", project: project.id });
      await connection.client.sessions.create({ title: "Loose" });
      open(connection);
      const list = await waitFor(() => within(sidebar()).getByRole("list", { name: "Sessions" }));
      await waitFor(() => expect(within(list).getAllByRole("link").map((link) => link.querySelector(".truncate.text-sm")!.textContent)).toEqual(["Loose"]));
      expect(within(sidebar()).queryByRole("region", { name: "Agents" })).toBeNull();
      expect(within(sidebar()).queryByRole("button", { name: /^Project:/ })).toBeNull();
      fireEvent.click(within(document.body).getByRole("button", { name: "Projects" }));
      await within(sidebar()).findByRole("region", { name: "Agents" });
      expect(within(sidebar()).getByRole("button", { name: /^Project:/ })).toBeTruthy();
    });
  });

  describe("the scope follows the open session", () => {
    test("opening a project chat in Chats switches to Projects and lists it; a segment chosen in the visit is not overridden", async () => {
      const connection = demoConnection();
      const project = await connection.client.projects.create({ name: "Shop", repos: [GIT] });
      const { session } = await connection.client.sessions.create({ title: "In shop", project: project.id });
      await connection.client.sessions.create({ title: "Loose" });
      open(connection);
      await waitFor(() => within(document.body).getByRole("button", { name: "Chats" }));
      window.location.hash = `#/sessions/${session.id}`;
      await waitFor(() => within(sidebar()).getByRole("button", { name: `Project: Shop` }));
      await waitFor(() => within(sidebar()).getByRole("link", { name: /In shop/ }));
      // the person chooses Chats: opening the chat again does not switch back
      fireEvent.click(within(document.body).getByRole("button", { name: "Chats" }));
      window.location.hash = "#/models";
      window.location.hash = `#/sessions/${session.id}`;
      await waitFor(() => within(sidebar()).getByRole("link", { name: /Loose/ }));
      expect(within(sidebar()).queryByRole("button", { name: /^Project:/ })).toBeNull();
    });
  });

  describe("chat header session selector", () => {
    // The selector lists what the sidebar lists; the open chat ("Open loose", outside the Projects scope) stays the title.
    test.each([
      ["Projects", ["In shop"]],
      ["Chats", ["Loose", "Open loose"]],
    ])("in the %s segment it lists %j", async (segment, expected) => {
      const connection = demoConnection();
      const project = await connection.client.projects.create({ name: "Shop", repos: [GIT] });
      await connection.client.sessions.create({ title: "In shop", project: project.id });
      await connection.client.sessions.create({ title: "Loose" });
      const { session } = await connection.client.sessions.create({ title: "Open loose" });
      if (segment === "Projects") {
        inProjects();
        markSegmentChosen();
      }
      open(connection);
      if (segment === "Projects") {
        await pick("Shop");
      }
      window.location.hash = `#/sessions/${session.id}`;
      const trigger = await waitFor(() => body().getByRole("button", { name: "Choose a session" }));
      await waitFor(() => expect(trigger.textContent).toContain("Open loose"));
      fireEvent.click(trigger);
      await waitFor(() => expect(body().getAllByRole("option").map((item) => item.textContent).filter((text) => text !== "All sessions").sort()).toEqual([...expected].sort()));
    });
  });

  describe("sidebar panes", () => {
    test.each([
      ["Shop", ["In shop"]],
    ])("choosing %s lists only its chats in the Chats pane", async (name, expected) => {
      const connection = demoConnection();
      const project = await connection.client.projects.create({ name: "Shop", repos: [GIT] });
      await connection.client.sessions.create({ title: "In shop", project: project.id });
      await connection.client.sessions.create({ title: "Loose" });
      inProjects();
      open(connection);
      await pick(name);
      const list = await waitFor(() => within(sidebar()).getByRole("list", { name: "Sessions" }));
      await waitFor(() => expect(within(list).getAllByRole("link").map((link) => link.querySelector(".truncate.text-sm")!.textContent)).toEqual(expected));
    });

    test("New chat makes the chat in the current project", async () => {
      const connection = demoConnection();
      const project = await connection.client.projects.create({ name: "Shop", repos: [GIT] });
      inProjects();
      const ui = open(connection);
      await pick("Shop");
      fireEvent.click(await within(document.body).findByLabelText("New session"));
      fireEvent.change(await ui.view.findByLabelText("Message"), { target: { value: "hello" } });
      fireEvent.click(ui.view.getByLabelText("Send"));
      await waitFor(async () => expect((await connection.client.sessions.list({ projectId: project.id })).items).toHaveLength(1));
    });

    test("the separator moves with the arrow keys, is remembered, and a double click restores the default", async () => {
      inProjects();
      open();
      const separator = await waitFor(() => within(sidebar()).getByRole("separator", { name: SEPARATOR }));
      giveHeight();
      expect(separator.getAttribute("aria-valuenow")).toBe(String(Math.round(SPLIT_DEFAULT * 100)));
      fireEvent.keyDown(separator, { key: "ArrowDown" });
      expect(separator.getAttribute("aria-valuenow")).toBe(String(Math.round((SPLIT_DEFAULT + SPLIT_STEP) * 100)));
      expect(window.localStorage.getItem(SPLIT_KEY)).toBe(String(SPLIT_DEFAULT + SPLIT_STEP));
      fireEvent.doubleClick(separator);
      expect(separator.getAttribute("aria-valuenow")).toBe(String(Math.round(SPLIT_DEFAULT * 100)));
      expect(window.localStorage.getItem(SPLIT_KEY)).toBeNull();
    });

    test("the separator line rests as the 1 px sidebar border and only thickens on hover, focus and drag", async () => {
      inProjects();
      open();
      const classes = (await waitFor(() => within(sidebar()).getByRole("separator", { name: SEPARATOR }))).className.split(" ");
      expect(classes).toContain("after:bg-sidebar-border");
      expect(classes).toContain("after:h-px");
      for (const state of ["hover", "focus-visible", "active"]) {
        expect(classes).toContain(`${state}:after:h-[3px]`);
        expect(classes).toContain(`${state}:after:bg-sidebar-ring`);
      }
    });

    test("under 768 px the sheet stacks the two panes with no separator", async () => {
      const width = window.innerWidth;
      window.innerWidth = 600;
      try {
        inProjects();
        const ui = open();
        fireEvent.click(await ui.view.findByLabelText("Open the menu"));
        const sheet = await waitFor(() => body().getByRole("dialog"));
        expect(within(sheet).getByRole("region", { name: "Agents" })).toBeTruthy();
        expect(within(sheet).queryByRole("separator")).toBeNull();
        fireEvent.click(within(sheet).getByLabelText("Settings"));
        await waitUntilGone(() => document.body.querySelector("[role=dialog]"));
      } finally {
        window.innerWidth = width;
      }
    });
  });
}
