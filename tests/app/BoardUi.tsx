import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { BoardView } from "@agent-harness/app/features/board/BoardView";
import { AssignmentTasksView } from "@agent-harness/app/features/board/AssignmentTasksView";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DEMO_UI } from "@agent-harness/app/demo/Ui";
import { registerBundledUiModules } from "@agent-harness/app/modules/BundledModules";
import { installHostObject } from "@agent-harness/app/modules/HostObject";
import { IssueLinkRole } from "@agent-harness/core/Issues";
import { TASK_BOARD_UI_ENTRY_ID, TASK_BOARD_UI_MODULE_FILE, TASK_BOARD_UI_MODULE_HASH, TASK_BOARD_UI_PLUGIN_ID } from "@agent-harness/plugin-task-board/Ui";

import { choosePopupOption, cleanup, fireEvent, pressTab, render, waitFor, within } from "./Dom";


const GIT = String.raw`C:\Work\shop-git`;
const PROJECT_KEY = "agent-harness-app.sidebar.project";

const body = () => within(document.body);
const has = (selector: string): boolean => document.querySelector(selector) !== null;

async function world() {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  const project = await demo.client.projects.create({ name: "Shop", repos: [GIT] });
  const { session } = await demo.client.sessions.create({ title: "In shop", project: project.id, agent: "orchestrator" });
  const { session: other } = await demo.client.sessions.create({ title: "Other chat", project: project.id, agent: "orchestrator" });
  window.localStorage.setItem(PROJECT_KEY, project.id);
  return { connection, demo, client: demo.client, link: demo.linkIssue, project, session, other };
}

const openBoard = (connection: Connection) => render(
  <ClientProvider value={{ client: connection.client, mode: "demo", label: "Board fixture" }}>
    <QueryClientProvider client={createQueryClient()}>
      <BoardView scope={{ kind: "project", projectId: window.localStorage.getItem(PROJECT_KEY)! }} title="Tasks" />
    </QueryClientProvider>
  </ClientProvider>,
);
const column = (name: string): HTMLElement => body().getByRole("region", { name, hidden: true });
const move = (title: string, to: string): Promise<void> => {
  const card = body().getByText(title).closest("[data-slot=board-card]") as HTMLElement;
  return choosePopupOption(within(card).getByLabelText(/^Move #\d+ to$/), to);
};

export function boardTests(): void {
  beforeEach(() => {
    window.localStorage.clear();
    window.location.hash = "";
  });
  afterEach(() => {
    cleanup();
  });

  describe("tasks board", () => {
    test("a task made in the dialog starts in Open and moves to In progress and to Done", async () => {
      const { connection } = await world();
      openBoard(connection);
      fireEvent.click(await body().findByRole("button", { name: "New task" }));
      fireEvent.change(await body().findByLabelText("Title"), { target: { value: "Fix the cart" } });
      fireEvent.click(body().getByRole("button", { name: "Create task" }));
      await waitFor(() => within(column("Open")).getByText("Fix the cart"));
      await move("Fix the cart", "In progress");
      await waitFor(() => within(column("In progress")).getByText("Fix the cart"));
      await move("Fix the cart", "Done");
      await waitFor(() => within(column("Done")).getByText("Fix the cart"));
      expect(within(column("Open")).queryByText("Fix the cart")).toBeNull();
    });

    test("a stale move refreshes the board: the card stays and shows what changed", async () => {
      const { connection, client, project } = await world();
      const issue = await client.issues.create({ title: "Old title", projectId: project.id });
      openBoard(connection);
      await waitFor(() => within(column("Open")).getByText("Old title"));
      await client.issues.update({ issueId: issue.id, title: "New title" });
      await move("Old title", "In progress");
      await waitFor(() => within(column("Open")).getByText("New title"));
      expect((await client.issues.get({ issueId: issue.id })).state).toBe("open");
    });

    test("opening a task edits its title and shows a comment in the log", async () => {
      const { connection, client, project } = await world();
      await client.issues.create({ title: "Draft", projectId: project.id });
      openBoard(connection);
      fireEvent.click(await body().findByRole("button", { name: /Draft/ }));
      const dialog = await waitFor(() => body().getByRole("dialog"));
      fireEvent.click(within(dialog).getByRole("button", { name: "Edit task" }));
      fireEvent.change(within(dialog).getByLabelText("Title"), { target: { value: "Final" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() => within(column("Open")).getByText("Final"));
      fireEvent.change(within(dialog).getByLabelText("Add a comment"), { target: { value: "looks <b>good</b>" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Comment" }));
      await waitFor(() => within(within(dialog).getByRole("region", { name: "Activity" })).getByText("looks <b>good</b>"));
    });

    describe("links", () => {
      async function linked() {
        const made = await world();
        const task = await made.client.issues.create({ title: "Linked task", projectId: made.project.id, assignee: { kind: "agent", ref: "orchestrator" } });
        await made.client.issues.create({ title: "Old task", projectId: made.project.id });
        const { session: worker } = await made.client.sessions.create({ title: "Worker chat", project: made.project.id, agent: "orchestrator" });
        made.link(task.id, { role: IssueLinkRole.Origin, sessionId: made.session.id, turnId: "turn-1", jobId: null, agentRef: null });
        made.link(task.id, { role: IssueLinkRole.Worker, sessionId: worker.id, turnId: "turn-2", jobId: null, agentRef: "builder" });
        return { ...made, worker };
      }
      const openTask = async (title: string) => {
        fireEvent.click(await body().findByRole("button", { name: new RegExp(title) }));
        return waitFor(() => body().getByRole("dialog"));
      };

      test("the dialog lists where the task was created and who worked on it", async () => {
        const { connection } = await linked();
        openBoard(connection);
        const dialog = await openTask("Linked task");
        const links = await waitFor(() => within(dialog).getByRole("region", { name: "Relationships" }));
        await waitFor(() => within(links).getByRole("button", { name: "Created in turn" }));
        expect(within(links).getByRole("button", { name: "Worked by builder" })).not.toBeNull();
      });

      test("a click on the worker row opens the subagent session", async () => {
        const { connection, worker } = await linked();
        openBoard(connection);
        const dialog = await openTask("Linked task");
        fireEvent.click(await within(dialog).findByRole("button", { name: "Worked by builder" }));
        await waitFor(() => expect(window.location.hash).toContain(worker.id));
      });

      test("an old task with no links shows no relationships", async () => {
        const { connection } = await linked();
        openBoard(connection);
        const dialog = await openTask("Old task");
        await waitFor(() => within(dialog).getByRole("region", { name: "Activity" }));
        expect(within(dialog).queryByText("Created in turn")).toBeNull();
      });

      test("the card shows the worker when it is not the assignee", async () => {
        const { connection } = await linked();
        openBoard(connection);
        const card = (await body().findByText("Linked task")).closest("[data-slot=board-card]") as HTMLElement;
        expect(within(card).getByText("builder")).not.toBeNull();
      });
    });

    test.each([
      ["state", "closed", ["Mine"], () => fireEvent.click(within(body().getByRole("group", { name: "Filter by state" })).getByRole("button", { name: "Done" }))],
      ["assignee", "agent:explorer", ["Scout"], () => choosePopupOption(body().getByLabelText("Filter by assignee"), /explorer/i)],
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
      await apply();
      await waitFor(() => expect(Array.from(document.querySelectorAll("[data-slot=board-card] .font-medium")).map((card) => card.textContent)).toEqual(shown));
    });

    test.each([
      ["the project board", false],
      ["the chat's Tasks tab", true],
    ])("%s lays the four columns in one focusable, snapping row of fixed-width columns", async (_name, inChat) => {
      const { connection, demo, project, session } = await world();
      if (inChat) {
        installHostObject();
        registerBundledUiModules();
        demo.setUi([...DEMO_UI, {
          id: `${TASK_BOARD_UI_PLUGIN_ID}/${TASK_BOARD_UI_ENTRY_ID}`,
          owner: TASK_BOARD_UI_PLUGIN_ID,
          entry: { slot: "app.pane", order: 100, kind: "module", title: "Tasks", entry: TASK_BOARD_UI_MODULE_FILE, replaces: "tasks" },
          module: { plugin: TASK_BOARD_UI_PLUGIN_ID, file: TASK_BOARD_UI_MODULE_FILE, hash: TASK_BOARD_UI_MODULE_HASH },
        }]);
        window.location.hash = `#/projects/${project.id}/sessions/${session.id}`;
        const view = render(<App connection={connection} />);
        pressTab(await view.findByRole("tab", { name: /^Tasks/ }));
      } else {
        openBoard(connection);
      }
      const scroller = await body().findByRole("group", { name: "Board columns" });
      expect(scroller.getAttribute("tabindex")).toBe("0");
      expect(scroller.className).toContain("overflow-x-scroll");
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

    test("a card is lifted by a drag, Escape puts it back and sends nothing", async () => {
      const { connection, client, project } = await world();
      const issue = await client.issues.create({ title: "Hold me", projectId: project.id });
      openBoard(connection);
      const card = (await body().findByText("Hold me")).closest("[data-slot=board-card]") as HTMLElement;
      fireEvent.pointerDown(card, { button: 0, clientX: 5, clientY: 5 });
      expect(has("[data-slot=board-drag-overlay]")).toBe(false);
      fireEvent.pointerMove(window, { clientX: 40, clientY: 30 });
      await waitFor(() => expect(has("[data-slot=board-drag-overlay]")).toBe(true));
      expect(has("[data-slot=board-ghost]")).toBe(true);
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(has("[data-slot=board-ghost]")).toBe(false));
      await waitFor(() => expect(has("[data-slot=board-drag-overlay]")).toBe(false));
      expect((await client.issues.get({ issueId: issue.id })).state).toBe("open");
      expect(within(column("Open")).getByText("Hold me")).not.toBeNull();
    });

    test("a press that does not move is a click and starts no drag", async () => {
      const { connection, client, project } = await world();
      await client.issues.create({ title: "Just click", projectId: project.id });
      openBoard(connection);
      const card = (await body().findByText("Just click")).closest("[data-slot=board-card]") as HTMLElement;
      fireEvent.pointerDown(card, { button: 0, clientX: 5, clientY: 5 });
      fireEvent.pointerMove(window, { clientX: 6, clientY: 5 });
      fireEvent.pointerUp(window, { clientX: 6, clientY: 5 });
      expect(has("[data-slot=board-drag-overlay]")).toBe(false);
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
        await choosePopupOption(within(row).getByLabelText(/^Move #\d+ to$/), "In progress");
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
        await choosePopupOption(body().getByLabelText("Filter by assignee"), /explorer/i);
        await waitFor(() => expect(rows()).toEqual(["Scout"]));
      });
    });

    test("a delegate sees its own task and the one below it; Whole chat shows all, read-only", async () => {
      const { connection, client, session } = await world();
      const own = await client.issues.create({ title: "Delegate task", sessionId: session.id });
      await client.issues.create({ title: "Delegate sub-task", sessionId: session.id, parentId: own.id });
      await client.issues.create({ title: "Unrelated task", sessionId: session.id });
      render(
        <ClientProvider value={{ client: connection.client, mode: "demo", label: "Delegate fixture" }}>
          <QueryClientProvider client={createQueryClient()}><AssignmentTasksView rootId={session.id} ownNumber={own.number} /></QueryClientProvider>
        </ClientProvider>,
      );
      await waitFor(() => within(column("Open")).getByText("Delegate sub-task"));
      expect(within(column("Open")).getByText("Delegate task")).toBeTruthy();
      expect(body().queryByText("Unrelated task")).toBeNull();
      expect(body().getByRole("button", { name: "New task" })).toBeTruthy();
      fireEvent.click(body().getByRole("button", { name: "Whole chat" }));
      await waitFor(() => within(column("Open")).getByText("Unrelated task"));
      expect(body().queryByRole("button", { name: "New task" })).toBeNull();
      expect(body().queryAllByLabelText(/^Move #\d+ to$/)).toHaveLength(0);
    });

    test("without a project the screen asks for one", async () => {
      const { connection } = await world();
      window.localStorage.clear();
      window.location.hash = "#/projects/";
      render(<App connection={connection} />);
      await body().findByRole("region", { name: "Projects" });
    });
  });
}
