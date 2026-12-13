import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ProjectSelector } from "@agent-harness/app/features/sidebar/ProjectSelector";
import { useCurrentProject } from "@agent-harness/app/features/sidebar/CurrentProject";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";

// The sidebar project selector, mounted over the demo. Registered by `Ui.test.tsx`.

const GIT = String.raw`C:\Work\shop-git`;
const body = () => within(document.body);

function mount(ui: React.ReactNode, demo = createDemoBackend({ validate: true })) {
  const value = { client: demo.client, mode: "demo" as const, label: "Demo" };
  const view = render(
    <ClientProvider value={value}>
      <QueryClientProvider client={createQueryClient()}>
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

}
