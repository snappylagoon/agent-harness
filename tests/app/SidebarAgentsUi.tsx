import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { useBusInvalidation } from "@agent-harness/app/features/events/useBusInvalidation";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AgentsList, resetAgentsFilter } from "@agent-harness/app/features/sidebar/AgentsList";
import { ProjectSelector } from "@agent-harness/app/features/sidebar/ProjectSelector";
import { openSessionTab, resetChatTabs } from "@agent-harness/app/features/tabs/useChatTabs";
import { useCurrentProject } from "@agent-harness/app/features/sidebar/CurrentProject";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";

// The sidebar's project selector and Agents pane, mounted alone over the demo (the frame is wired in SidebarUi.tsx). Registered by `Ui.test.tsx`.

const GIT = String.raw`C:\Work\shop-git`;
const body = () => within(document.body);

/** What the shell mounts once: the bus is what keeps the lists current. */
function Bus() {
  useBusInvalidation();
  return null;
}

function mount(ui: React.ReactNode, demo = createDemoBackend({ validate: true })) {
  const value = { client: demo.client, mode: "demo" as const, label: "Demo" };
  const view = render(
    <ClientProvider value={value}>
      <QueryClientProvider client={createQueryClient()}>
        <Bus />
        {ui}
      </QueryClientProvider>
    </ClientProvider>,
  );
  return { client: demo.client, view };
}

function Chosen() {
  const [id] = useCurrentProject();
  return <output aria-label="chosen">{id ?? "none"}</output>;
}

export function sidebarAgentsTests(): void {
  beforeEach(() => {
    window.localStorage.clear();
    window.location.hash = "";
  });
  afterEach(() => {
    cleanup();
    resetChatTabs();
    resetAgentsFilter();
  });

  describe("sidebar project selector", () => {
    test("it lists the projects (no No project choice), and picking one is remembered", async () => {
      const demo = createDemoBackend({ validate: true });
      const project = await demo.client.projects.create({ name: "Shop", repos: [GIT] });
      const { view } = mount(
        <>
          <ProjectSelector />
          <Chosen />
        </>,
        demo,
      );
      await waitFor(() => view.getByRole("button", { name: "Project: Select a project" }));
      fireEvent.click(view.getByRole("button", { name: "Project: Select a project" }));
      await waitFor(() => body().getByRole("menuitem", { name: "Shop" }));
      expect(body().queryByRole("menuitem", { name: "No project" })).toBeNull();
      fireEvent.click(body().getByRole("menuitem", { name: "Shop" }));
      await waitFor(() => expect(view.getByLabelText("chosen").textContent).toBe(project.id));
      await waitFor(() => view.getByRole("button", { name: "Project: Shop" }));
      await waitFor(() => within(view.getByRole("button", { name: "Project: Shop" })).getByText("1 repo"));
    });

    test("New project opens the creation modal, and the project it makes is selected", async () => {
      const demo = createDemoBackend({ validate: true });
      const { view } = mount(
        <>
          <ProjectSelector />
          <Chosen />
        </>,
        demo,
      );
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Project: Select a project" })));
      const first = await waitFor(() => body().getAllByRole("menuitem")[0] as HTMLElement);
      expect(first.textContent).toBe("New project");
      fireEvent.click(body().getByRole("menuitem", { name: "New project" }));
      const dialog = await waitFor(() => body().getByRole("dialog", { name: "New project" }));
      fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Fresh" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Create project" }));
      await waitFor(() => view.getByRole("button", { name: "Project: Fresh" }));
      expect((await demo.client.projects.list({})).items.map((project) => project.name)).toEqual(["Fresh"]);
      expect(body().queryByRole("dialog", { name: "New project" })).toBeNull();
    });

    test("the Project settings button is not rendered with no project selected", async () => {
      const { view } = mount(<ProjectSelector />);
      await waitFor(() => view.getByRole("button", { name: "Project: Select a project" }));
      expect(view.queryByRole("button", { name: "Project settings" })).toBeNull();
    });

    test("the Project settings button opens the Projects tab for the selected project, without opening the menu", async () => {
      const demo = createDemoBackend({ validate: true });
      const project = await demo.client.projects.create({ name: "Shop", repos: [GIT] });
      window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
      const { view } = mount(<ProjectSelector />, demo);
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Project settings" })));
      expect(window.location.hash).toBe(`#/settings?tab=projects&project=${project.id}`);
      expect(body().queryByRole("menuitem", { name: "Manage projects" })).toBeNull();
    });

    test("a stored project that no longer exists reads as no selection", async () => {
      window.localStorage.setItem("agent-harness-app.sidebar.project", "gone");
      const { view } = mount(<ProjectSelector />);
      await waitFor(() => view.getByRole("button", { name: "Project: Select a project" }));
    });
  });

  describe("sidebar agents pane", () => {
    test("with no chat and no project it says to pick a project, and the switch is off", () => {
      const { view } = mount(<AgentsList sessionId={null} projectId={null} />);
      expect(view.getByText("Pick a project to see its agents")).toBeTruthy();
      expect(view.getByRole("switch", { name: "All in project" }).hasAttribute("data-disabled")).toBe(true);
    });

    test("a chat with no delegate says so", async () => {
      const demo = createDemoBackend({ validate: true });
      const { session } = await demo.client.sessions.create({ title: "Lead" });
      const { view } = mount(<AgentsList sessionId={session.id} projectId={null} />, demo);
      await waitFor(() => view.getByText("No agents yet"));
    });

    test("a delegate row shows its agent, task and state; clicking it opens its chat as a pane of the lead's group (the address is the agent's) and marks it seen", async () => {
      const demo = createDemoBackend({ validate: true });
      const { client } = demo;
      const { session } = await client.sessions.create({ title: "Lead" });
      await client.turns.start({ sessionId: session.id, message: "delegate it" });
      await waitFor(async () => expect((await client.sessions.delegates({ sessionId: session.id })).items.map((one) => one.agentState)).toEqual(["done"]));
      const { view } = mount(<AgentsList sessionId={session.id} projectId={null} />, demo);
      const row = await waitFor(() => view.getByRole("list", { name: "Agents list" }).querySelector<HTMLElement>("[data-slot=agent-row]")!);
      expect(within(row).getByText("researcher")).toBeTruthy();
      expect(within(row).getByText("Done (unseen)")).toBeTruthy();
      const child = row.getAttribute("data-session")!;
      fireEvent.click(within(row).getByRole("button"));
      expect(window.location.hash).toBe(`#/sessions/${child}`);
      await waitFor(async () => expect((await client.sessions.delegates({ sessionId: session.id })).items[0]!.viewedAt).not.toBeNull());
      await waitFor(() => within(view.getByRole("list", { name: "Agents list" })).getByText("Idle"));
    });

    test("a delegate spawned after the pane showed an empty list appears on its own, and stays", async () => {
      const demo = createDemoBackend({ validate: true });
      const { session } = await demo.client.sessions.create({ title: "Lead" });
      const { view } = mount(<AgentsList sessionId={session.id} projectId={null} />, demo);
      await waitFor(() => view.getByText("No agents yet"));
      await demo.client.turns.start({ sessionId: session.id, message: "delegate it" });
      await waitFor(() => view.getByRole("list", { name: "Agents list" }).querySelector("[data-slot=agent-row]")!);
    });

    test("with a sub-agent open, the pane lists its siblings and marks the open one", async () => {
      const demo = createDemoBackend({ validate: true });
      const { client } = demo;
      const { session } = await client.sessions.create({ title: "Lead" });
      await client.turns.start({ sessionId: session.id, message: "delegate it" });
      await client.turns.start({ sessionId: session.id, message: "delegate it" });
      await waitFor(async () => expect((await client.sessions.delegates({ sessionId: session.id })).items.length).toBe(2));
      const open = (await client.sessions.delegates({ sessionId: session.id })).items[0]!.id;
      const { view } = mount(<AgentsList sessionId={open} projectId={null} />, demo);
      await waitFor(() => expect(view.getByRole("list", { name: "Agents list" }).querySelectorAll("[data-slot=agent-row]").length).toBe(2));
      const current = view.getByRole("list", { name: "Agents list" }).querySelectorAll("[aria-current=true]");
      expect(current.length).toBe(1);
      expect(current[0]!.getAttribute("data-session")).toBe(open);
    });

    test.each([
      { shown: "the chat itself", open: (lead: string, _child: string) => lead },
      { shown: "a sub-agent", open: (_lead: string, child: string) => child },
    ])("the chat that started the agents is the first row, even when $shown is open; a click shows its Chat tab over an opened agent tab", async ({ open }) => {
      const demo = createDemoBackend({ validate: true });
      const { client } = demo;
      const { session } = await client.sessions.create({ title: "Lead" });
      await client.turns.start({ sessionId: session.id, message: "delegate it" });
      await waitFor(async () => expect((await client.sessions.delegates({ sessionId: session.id })).items.length).toBe(1));
      const child = (await client.sessions.delegates({ sessionId: session.id })).items[0]!.id;
      const { view } = mount(<AgentsList sessionId={open(session.id, child)} projectId={null} />, demo);
      const list = await waitFor(() => view.getByRole("list", { name: "Agents list" }));
      const root = await waitFor(() => list.querySelector<HTMLElement>("[data-slot=agent-root]")!);
      expect(list.firstElementChild).toBe(root);
      expect(root.getAttribute("data-session")).toBe(session.id);
      const button = within(root).getByRole("button", { name: /Lead/ });
      const chatOpen = open(session.id, child) === session.id;
      expect(button.hasAttribute("aria-current")).toBe(chatOpen);
      openSessionTab(session.id, child, "researcher");
      await waitFor(() => expect(button.hasAttribute("aria-current")).toBe(false));
      fireEvent.click(button);
      expect(window.location.hash).toBe(`#/sessions/${session.id}`);
      await waitFor(() => expect(button.hasAttribute("aria-current")).toBe(chatOpen));
    });

    test("the filter popup counts the rows by state; unchecking a state hides its rows, the button shows it, Clear resets", async () => {
      const demo = createDemoBackend({ validate: true });
      const { client } = demo;
      const project = await client.projects.create({ name: "Shop", repos: [GIT] });
      const { session } = await client.sessions.create({ title: "Lead", project: project.id });
      const { session: other } = await client.sessions.create({ title: "Other", project: project.id });
      await client.turns.start({ sessionId: session.id, message: "delegate it" });
      await client.turns.start({ sessionId: other.id, message: "delegate it" });
      const all = async () => (await client.sessions.delegates({ projectId: project.id })).items;
      await waitFor(async () => expect((await all()).map((one) => one.agentState)).toEqual(["done", "done"]));
      await client.sessions.markSeen({ sessionId: (await all())[0]!.id });
      const { view } = mount(<AgentsList sessionId={session.id} projectId={project.id} />, demo);
      fireEvent.click(view.getByText("All in project"));
      await waitFor(() => expect(view.getByRole("list", { name: "Agents list" }).querySelectorAll("[data-slot=agent-row]").length).toBe(2));
      fireEvent.click(view.getByRole("button", { name: "Filter agents" }));
      const done = await waitFor(() => body().getByRole("checkbox", { name: /^Done/ }));
      expect(body().getByRole("checkbox", { name: /^Idle/ }).closest("li")!.textContent).toBe("Idle1");
      expect(done.closest("li")!.textContent).toBe("Done1");
      fireEvent.click(done);
      await waitFor(() => view.getByRole("button", { name: "Filter agents (1)" }));
      const states = () => [...view.getByRole("list", { name: "Agents list" }).querySelectorAll("[data-slot=agent-row]")].map((row) => row.getAttribute("data-state"));
      await waitFor(() => expect(states()).toEqual(["idle"]));
      fireEvent.click(body().getByRole("button", { name: "Clear" }));
      await waitFor(() => expect(states().sort()).toEqual(["done", "idle"]));
      view.getByRole("button", { name: "Filter agents" });
    });

    test("when the filter hides every row it says so, with a Clear link; an empty list still says No agents yet", async () => {
      const demo = createDemoBackend({ validate: true });
      const { client } = demo;
      const { session } = await client.sessions.create({ title: "Lead" });
      await client.turns.start({ sessionId: session.id, message: "delegate it" });
      await waitFor(async () => expect((await client.sessions.delegates({ sessionId: session.id })).items.length).toBe(1));
      const { view } = mount(<AgentsList sessionId={session.id} projectId={null} />, demo);
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Filter agents" })));
      fireEvent.click(await waitFor(() => body().getByRole("checkbox", { name: /^Done/ })));
      await waitFor(() => view.getByText(/No agents match the filter/));
      expect(view.queryByText("No agents yet")).toBeNull();
      fireEvent.click(within(view.getByText(/No agents match the filter/)).getByRole("button", { name: "Clear" }));
      await waitFor(() => view.getByText("Done (unseen)"));
    });
  });
}
