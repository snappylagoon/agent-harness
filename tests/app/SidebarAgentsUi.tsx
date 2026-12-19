import { WorkspaceNavigationProvider } from "@agent-harness/app/features/navigation/WorkspaceNavigation";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import axe from "axe-core";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ProjectSelector } from "@agent-harness/app/features/sidebar/ProjectSelector";
import { useSidebarProject } from "@agent-harness/app/features/sidebar/CurrentProject";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";

// The sidebar project selector, mounted over the demo. Registered by `Ui.test.tsx`.

const GIT = String.raw`C:\Work\shop-git`;
const body = () => within(document.body);

function mount(ui: React.ReactNode, demo = createDemoBackend({ validate: true })) {
  const value = { client: demo.client, mode: "demo" as const, label: "Demo" };
  const view = render(
    <ClientProvider value={value}>
      <QueryClientProvider client={createQueryClient()}>
        <WorkspaceNavigationProvider>{ui}</WorkspaceNavigationProvider>
      </QueryClientProvider>
    </ClientProvider>,
  );
  return { client: demo.client, view };
}

function Chosen() {
  const id = useSidebarProject();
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
      expect(body().getAllByRole("menuitem").map(item => item.textContent)).toEqual(["New project", "Shop", "Manage projects"]);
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

    test("Project settings is absent with no project selected", async () => {
      const { view } = mount(<ProjectSelector />);
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Project: Select a project" })));
      await waitFor(() => body().getByRole("menuitem", { name: "Manage projects" }));
      expect(body().queryByRole("menuitem", { name: "Project settings" })).toBeNull();
      expect(view.queryByRole("button", { name: "Project settings" })).toBeNull();
    });

    test("Project settings opens a modal of the selected project, not the Settings page, and saves a rename", async () => {
      const demo = createDemoBackend({ validate: true });
      const project = await demo.client.projects.create({ name: "Shop", repos: [GIT] });
      window.location.hash = `#/projects/${project.id}`;
      const { view } = mount(<ProjectSelector />, demo);
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Project settings" })));
      const dialog = await waitFor(() => body().getByRole("dialog", { name: "Project settings: Shop" }));
      expect(window.location.hash).not.toContain("/settings");
      await waitFor(() => within(dialog).getByRole("table", { name: "Repos of Shop" }));
      fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Store" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save changes" }));
      await waitFor(() => view.getByRole("button", { name: "Project: Store", hidden: true }));
      expect((await demo.client.projects.get({ projectId: project.id })).name).toBe("Store");
      fireEvent.click(within(dialog).getByRole("button", { name: "Close" }));
      await waitFor(() => expect(body().queryByRole("dialog", { name: /Project settings/ })).toBeNull());
    });

    test("the project settings modal gives a person a role and takes it away", async () => {
      const demo = createDemoBackend({ validate: true });
      const project = await demo.client.projects.create({ name: "Shop", repos: [GIT] });
      window.location.hash = `#/projects/${project.id}`;
      const { view } = mount(<ProjectSelector />, demo);
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Project settings" })));
      const dialog = await waitFor(() => body().getByRole("dialog", { name: "Project settings: Shop" }));
      fireEvent.change(within(dialog).getByLabelText("Person"), { target: { value: "ana" } });
      fireEvent.change(within(dialog).getByLabelText("Role"), { target: { value: "editor" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Add person" }));
      await waitFor(() => within(dialog).getByText("Editor"));
      fireEvent.click(within(dialog).getByRole("button", { name: "Remove ana" }));
      await waitFor(() => expect(within(dialog).queryByRole("button", { name: "Remove ana" })).toBeNull());
    });

    test("the project settings modal has no accessibility violation", async () => {
      const demo = createDemoBackend({ validate: true });
      const project = await demo.client.projects.create({ name: "Shop", repos: [GIT] });
      window.location.hash = `#/projects/${project.id}`;
      const { view } = mount(<ProjectSelector />, demo);
      fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Project settings" })));
      const dialog = await waitFor(() => body().getByRole("dialog", { name: "Project settings: Shop" }));
      await waitFor(() => within(dialog).getByRole("table", { name: "Repos of Shop" }));
      await waitFor(() => within(dialog).getByText("Nobody else has a role on this project."));
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });

    test("the selector and the Settings button share one reveal state, duration and easing", async () => {
      const demo = createDemoBackend({ validate: true });
      const project = await demo.client.projects.create({ name: "Shop", repos: [GIT] });
      window.location.hash = `#/projects/${project.id}`;
      const { view } = mount(<ProjectSelector />, demo);
      await waitFor(() => view.getByRole("button", { name: "Project settings" }));
      const row = document.querySelector("[data-slot='project-selector-row']") as HTMLElement;
      const cell = view.getByRole("button", { name: "Project settings" }).parentElement as HTMLElement;
      for (const element of [row, cell]) {
        expect(element.className).toContain("duration-150");
        expect(element.className).toContain("ease-out");
        expect(element.className).toContain("motion-reduce:transition-none");
        expect(element.className).toContain("data-[reveal=true]");
      }
      expect(row.className).toContain("h-(--chrome-control-height)");
      expect(row.className).toContain("var(--chrome-control-height)");
      expect(cell.dataset.reveal).toBe(row.dataset.reveal);
    });

    test("the Settings button is not left behind when the menu closes with no choice", async () => {
      const demo = createDemoBackend({ validate: true });
      const project = await demo.client.projects.create({ name: "Shop", repos: [GIT] });
      window.location.hash = `#/projects/${project.id}`;
      const { view } = mount(<ProjectSelector />, demo);
      const trigger = await waitFor(() => view.getByRole("button", { name: "Project: Shop" }));
      const row = () => document.querySelector("[data-slot='project-selector-row']") as HTMLElement;
      expect(row().dataset.reveal).toBe("false");
      fireEvent.pointerEnter(row());
      expect(row().dataset.reveal).toBe("true");
      // a mouse user: the focus the menu gives back to the trigger is not keyboard focus (the DOM has no :focus-visible heuristic here)
      (trigger as { matches: unknown }).matches = () => false;
      fireEvent.click(trigger);
      await waitFor(() => body().getByRole("menuitem", { name: "Manage projects" }));
      fireEvent.pointerLeave(row());
      fireEvent.keyDown(body().getByRole("menu"), { key: "Escape" });
      await waitFor(() => expect(body().queryByRole("menuitem", { name: "Manage projects" })).toBeNull());
      expect(row().dataset.reveal).toBe("false");
      // keyboard focus on the row reveals it, and leaving it hides it again
      (trigger as { matches: unknown }).matches = (selector: string) => selector === ":focus-visible";
      fireEvent.focus(trigger);
      expect(row().dataset.reveal).toBe("true");
      fireEvent.blur(trigger, { relatedTarget: document.body });
      expect(row().dataset.reveal).toBe("false");
    });

    test("a long project name and its repo count remain accessible in the compact selector", async () => {
      const demo = createDemoBackend({ validate: true });
      const name = "A project name that is much longer than the sidebar footer";
      const project = await demo.client.projects.create({ name, repos: [GIT] });
      window.location.hash = `#/projects/${project.id}`;
      const { view } = mount(<ProjectSelector />, demo);
      const trigger = await waitFor(() => view.getByRole("button", { name: `Project: ${name}` }));
      await waitFor(() => expect(trigger.getAttribute("aria-description")).toBe("1 repo"));
      expect(trigger.title).toBe(name);
      expect(within(trigger).getByText("1 repo")).toBeTruthy();
    });

    test("a stored project that no longer exists reads as no selection", async () => {
      window.localStorage.setItem("agent-harness-app.sidebar.project", "gone");
      const { view } = mount(<ProjectSelector />);
      await waitFor(() => view.getByRole("button", { name: "Project: Select a project" }));
    });
  });

}
