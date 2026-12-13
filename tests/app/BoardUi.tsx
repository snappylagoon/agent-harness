import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetCurrentProject } from "@agent-harness/app/features/sidebar/CurrentProject";

import { cleanup, fireEvent, pressTab, render, waitFor, within } from "./Dom";

// The Tasks board in the DOM, on the demo backend: create, move, edit, comment, the conflict refresh, the filters, and the two scopes (a chat's
// board and the project's). The pure rules are in BoardLogic.test.ts. Registered by `Ui.test.tsx`, which owns the one DOM.

const GIT = String.raw`C:\Work\shop-git`;
const PROJECT_KEY = "agent-harness-app.sidebar.project";

const body = () => within(document.body);

/** A demo world with a project "Shop" and a chat in it; the project is the selected one. */
async function world() {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  const project = await demo.client.projects.create({ name: "Shop", repos: [GIT] });
  const { session } = await demo.client.sessions.create({ title: "In shop", project: project.id, agent: "orchestrator" });
  const { session: other } = await demo.client.sessions.create({ title: "Other chat", project: project.id, agent: "orchestrator" });
  window.localStorage.setItem(PROJECT_KEY, project.id);
  resetCurrentProject();
  return { connection, client: demo.client, project, session, other };
}

const openBoard = (connection: Connection) => {
  window.location.hash = "#/board";
  return render(<App connection={connection} />);
};
const column = (name: string): HTMLElement => body().getByRole("region", { name, hidden: true });
const move = (title: string, to: string): void => {
  const card = body().getByText(title).closest("[data-slot=board-card]") as HTMLElement;
  fireEvent.change(within(card).getByLabelText(/^Move #\d+ to$/), { target: { value: to } });
};

export function boardTests(): void {
  beforeEach(() => {
    window.localStorage.clear();
    window.location.hash = "";
  });
  afterEach(() => {
    cleanup();
    resetCurrentProject();
  });

  describe("tasks board", () => {
    test("a task made in the dialog starts in Open and moves to In progress and to Done", async () => {
      const { connection } = await world();
      openBoard(connection);
      fireEvent.click(await body().findByRole("button", { name: "New task" }));
      fireEvent.change(await body().findByLabelText("Title"), { target: { value: "Fix the cart" } });
      fireEvent.click(body().getByRole("button", { name: "Create task" }));
      await waitFor(() => within(column("Open")).getByText("Fix the cart"));
      move("Fix the cart", "in_progress");
      await waitFor(() => within(column("In progress")).getByText("Fix the cart"));
      move("Fix the cart", "closed");
      await waitFor(() => within(column("Done")).getByText("Fix the cart"));
      expect(within(column("Open")).queryByText("Fix the cart")).toBeNull();
    });

    test("a stale move refreshes the board: the card stays and shows what changed", async () => {
      const { connection, client, project } = await world();
      const issue = await client.issues.create({ title: "Old title", projectId: project.id });
      openBoard(connection);
      await waitFor(() => within(column("Open")).getByText("Old title"));
      await client.issues.update({ issueId: issue.id, title: "New title" });
      move("Old title", "in_progress");
      await waitFor(() => within(column("Open")).getByText("New title"));
      expect((await client.issues.get({ issueId: issue.id })).state).toBe("open");
    });

    test("opening a task edits its title and shows a comment in the log", async () => {
      const { connection, client, project } = await world();
      await client.issues.create({ title: "Draft", projectId: project.id });
      openBoard(connection);
      fireEvent.click(await body().findByRole("button", { name: /Draft/ }));
      const dialog = await waitFor(() => body().getByRole("dialog"));
      fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Final" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() => within(column("Open")).getByText("Final"));
      fireEvent.change(within(dialog).getByLabelText("Add a comment"), { target: { value: "looks <b>good</b>" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Comment" }));
      await waitFor(() => within(within(dialog).getByRole("region", { name: "Activity" })).getByText("looks <b>good</b>"));
    });

    test.each([
      ["state", "closed", ["Mine"], () => fireEvent.click(within(body().getByRole("group", { name: "Filter by state" })).getByRole("button", { name: "Done" }))],
      ["assignee", "agent:explorer", ["Scout"], () => fireEvent.change(body().getByLabelText("Filter by assignee"), { target: { value: "agent:explorer" } })],
      ["search", "", ["Scout"], () => fireEvent.change(body().getByLabelText("Search tasks"), { target: { value: "sco" } })],
    ])("the filter by %s hides the other cards", async (_name, value, shown, apply) => {
      const { connection, client, project } = await world();
      await client.issues.create({ title: "Mine", projectId: project.id });
      await client.issues.create({ title: "Scout", projectId: project.id, assignee: { kind: "agent", ref: "explorer" } });
      if (value === "closed") {
        const done = await client.issues.create({ title: "Mine", projectId: project.id });
        await client.issues.update({ issueId: done.id, state: "closed", closeReason: "completed" });
      }
      openBoard(connection);
      await waitFor(() => body().getByText("Scout"));
      apply();
      await waitFor(() => expect(Array.from(document.querySelectorAll("[data-slot=board-card] .font-medium")).map((card) => card.textContent)).toEqual(shown));
    });

    test("the chat board shows only the chat's tasks, the project board shows them all", async () => {
      const { connection, client, session, other } = await world();
      await client.issues.create({ title: "Here", sessionId: session.id });
      await client.issues.create({ title: "Elsewhere", sessionId: other.id });
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<App connection={connection} />);
      pressTab(await view.findByRole("tab", { name: /^Tasks/ }));
      await waitFor(() => within(column("Open")).getByText("Here"));
      expect(body().queryByText("Elsewhere")).toBeNull();
      view.unmount();
      cleanup();
      openBoard(connection);
      await waitFor(() => within(column("Open")).getByText("Elsewhere"));
      expect(within(column("Open")).getByText("Here")).not.toBeNull();
    });

    test.each([
      ["the project board", false],
      ["the chat's Tasks tab", true],
    ])("%s lays the four columns in one focusable, snapping row of fixed-width columns", async (_name, inChat) => {
      const { connection, session } = await world();
      if (inChat) {
        window.location.hash = `#/sessions/${session.id}`;
        const view = render(<App connection={connection} />);
        pressTab(await view.findByRole("tab", { name: /^Tasks/ }));
      } else {
        openBoard(connection);
      }
      const scroller = await body().findByRole("group", { name: "Board columns" });
      expect(scroller.getAttribute("tabindex")).toBe("0");
      expect(scroller.className).toContain("overflow-x-auto");
      expect(scroller.className).toContain("snap-x");
      for (const name of ["Open", "In progress", "In review", "Done"]) {
        const one = column(name);
        expect(one.parentElement).toBe(scroller);
        expect(one.className).toContain("shrink-0");
        expect(one.className).toContain("sm:w-72");
        expect(one.className).toContain("w-[85%]");
        expect(within(one).getByText("No tasks")).not.toBeNull();
        expect(one.querySelector("[data-slot=board-cards]")?.className).toContain("min-h-24");
      }
    });

    describe("views", () => {
      const choose = (name: string) => fireEvent.click(within(body().getByRole("group", { name: "View" })).getByRole("button", { name: name }));
      const rows = () => Array.from(document.querySelectorAll("[data-slot=task-row] td:nth-child(2) button")).map((row) => row.textContent);

      test("the board is the default, the toggle switches to the list and the choice is remembered", async () => {
        const { connection, client, project } = await world();
        await client.issues.create({ title: "Mine", projectId: project.id });
        openBoard(connection);
        await waitFor(() => column("Open"));
        expect(document.querySelector("[data-slot=task-row]")).toBeNull();
        choose("List view");
        await waitFor(() => expect(rows()).toEqual(["Mine"]));
        expect(window.localStorage.getItem("agent-harness-app.tasks.view")).toBe("list");
        cleanup();
        openBoard(connection);
        await waitFor(() => expect(rows()).toEqual(["Mine"]));
        choose("Board view");
        await waitFor(() => within(column("Open")).getByText("Mine"));
      });

      test("a row opens the task and the state of a row moves it", async () => {
        const { connection, client, project } = await world();
        await client.issues.create({ title: "Mine", projectId: project.id });
        window.localStorage.setItem("agent-harness-app.tasks.view", "list");
        openBoard(connection);
        await waitFor(() => expect(rows()).toEqual(["Mine"]));
        const row = document.querySelector("[data-slot=task-row]") as HTMLElement;
        fireEvent.change(within(row).getByLabelText(/^Move #\d+ to$/), { target: { value: "in_progress" } });
        await waitFor(() => expect(within(document.querySelector("[data-slot=task-row]") as HTMLElement).getByText("In progress")).not.toBeNull());
        fireEvent.click(within(row).getByRole("button", { name: "Mine" }));
        await body().findByRole("dialog");
      });

      test("the search and the assignee filter apply to the list", async () => {
        const { connection, client, project } = await world();
        await client.issues.create({ title: "Mine", projectId: project.id });
        await client.issues.create({ title: "Scout", projectId: project.id, assignee: { kind: "agent", ref: "explorer" } });
        window.localStorage.setItem("agent-harness-app.tasks.view", "list");
        openBoard(connection);
        await waitFor(() => expect(rows()).toEqual(["Scout", "Mine"]));
        fireEvent.change(body().getByLabelText("Filter by assignee"), { target: { value: "agent:explorer" } });
        await waitFor(() => expect(rows()).toEqual(["Scout"]));
      });
    });

    test("without a project the screen asks for one", async () => {
      const { connection } = await world();
      window.localStorage.clear();
      resetCurrentProject();
      openBoard(connection);
      await body().findByText("Select a project to see its tasks");
    });
  });
}
