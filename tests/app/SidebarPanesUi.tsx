import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { SEGMENT_KEY, SidebarSegment, markSegmentChosen, resetCurrentProject, resetSidebarSegment } from "@agent-harness/app/features/sidebar/CurrentProject";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The shared Chats and Projects list, scope, New chat and mobile sheet.

const GIT = String.raw`C:\Work\shop-git`;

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
    test("Chats shows loose chats; Projects adds its selector without an Agents pane or splitter", async () => {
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
      expect(within(sidebar()).queryByRole("region", { name: "Agents" })).toBeNull();
      expect(within(sidebar()).queryByRole("separator", { name: /Chats and Agents/ })).toBeNull();
      const footer = sidebar().querySelector<HTMLElement>("[data-slot=sidebar-footer]")!;
      expect(within(footer).getByRole("button", { name: /^Project:/ })).toBeTruthy();
      for (const label of ["Options", "Models and usage", "Theme"]) {
        expect(within(footer).getByLabelText(label)).toBeTruthy();
      }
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

    test("under 768 px the sheet shows one session list with no Agents pane or separator", async () => {
      const width = window.innerWidth;
      window.innerWidth = 600;
      try {
        inProjects();
        const ui = open();
        fireEvent.click(await ui.view.findByLabelText("Open the menu"));
        const sheet = await waitFor(() => body().getByRole("dialog"));
        expect(within(sheet).queryByRole("region", { name: "Agents" })).toBeNull();
        expect(within(sheet).queryByRole("separator")).toBeNull();
        fireEvent.click(within(sheet).getByLabelText("Settings"));
        await waitUntilGone(() => document.body.querySelector("[role=dialog]"));
      } finally {
        window.innerWidth = width;
      }
    });
  });
}
