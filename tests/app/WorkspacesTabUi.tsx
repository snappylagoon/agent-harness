import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { resetRightSidebar } from "@agent-harness/app/features/surfaces/RightSidebarState";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { resetSession } from "@agent-harness/app/slots/Session";
import { setNative } from "@agent-harness/app/native/Native";
import { EventType } from "@agent-harness/event-bus";
import { COUNCIL_SESSION_TYPE } from "@agent-harness/plugin-council/Ui";

import { QueryClientProvider, createQueryClient, keys } from "@agent-harness/app/client/Query";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { INVALIDATES } from "@agent-harness/app/features/events/useBusInvalidation";
import { WorkspacesTab } from "@agent-harness/app/features/workspaces/WorkspacesTab";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";


const WAIT = { timeout: 15_000 };
const TEST_TIMEOUT = 40_000;
const SHOP = String.raw`C:\Work\shop`;
const GIT_REPO = String.raw`C:\Work\shop-repo`;

type Demo = ReturnType<typeof createDemoBackend>;

const open = async (setup?: (demo: Demo, projectId: string) => Promise<void>, repo: string = SHOP) => {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  const project = await demo.client.projects.create({ name: "Shop", repos: [repo] });
  await setup?.(demo, project.id);
  window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
  window.location.hash = `#/projects/${project.id}`;
  const view = render(<App connection={connection} />);
  fireEvent.click(await view.findByRole("tab", { name: "Git branches & workspaces" }, WAIT));
  fireEvent.click(await view.findByRole("tab", { name: "Worktrees" }, WAIT));
  await view.findByRole("tabpanel", { name: "Worktrees" }, WAIT);
  return { view, demo, projectId: project.id };
};

const panel = (): HTMLElement => document.querySelector<HTMLElement>('[role="tabpanel"][aria-label="Worktrees"]')!;

export function workspacesTabTests(): void {
  beforeEach(() => {
    window.history.replaceState(null, "", "#/chats");
    resetPluginState();
    resetLayouts();
  });
  afterEach(() => {
    cleanup();
    resetSession();
    window.localStorage.clear();
    resetPluginState();
    resetLayouts();
    resetRightSidebar();
  });

  describe("the Git tab of the right sidebar", () => {
    test("the branch switcher lists branches without a checkout and the occupied path", async () => {
      const { view } = await open(undefined, GIT_REPO);
      fireEvent.click(await view.findByRole("tab", { name: "Changes" }, WAIT));
      const changes = await view.findByRole("tabpanel", { name: "Changes" }, WAIT);
      fireEvent.click(await within(changes).findByRole("button", { name: /^Git branch: / }, WAIT));
      const list = await view.findByRole("list", { name: "Local branches" }, WAIT);
      expect(list.querySelector('[data-branch="feature/search"]')?.textContent).toContain("Not checked out");
      expect(list.querySelector('[data-current="true"]')?.textContent).toContain("Project checkout");
      expect(within(list).getByRole("button", { name: "Open folder for main" })).toBeTruthy();
    }, TEST_TIMEOUT);

    test.each([
      ["Changes", /^Changes/],
      ["PR", /^PR/],
      ["Worktrees", /^Worktrees$/],
    ])("the %s sub-tab shows its own panel", async (label, tabName) => {
      const { view } = await open(undefined, GIT_REPO);
      const tab = await view.findByRole("tab", { name: tabName }, WAIT);
      fireEvent.click(tab);
      expect(tab.getAttribute("aria-selected")).toBe("true");
      const getPanel = () => view.getByRole("tabpanel", { name: label });
      if (label === "Changes") await waitFor(() => expect(getPanel().textContent).toContain("#1562"), WAIT);
      else if (label === "PR") await waitFor(() => expect(getPanel().textContent).toContain("Add the search feature"), WAIT);
      else await waitFor(() => expect(getPanel().textContent).toContain("No workspaces yet."), WAIT);
      expect(view.getAllByRole("tabpanel", { name: label }).length).toBe(1);
    }, TEST_TIMEOUT);

    test("the project history shows the commits when no session is focused", async () => {
      const { view } = await open(undefined, GIT_REPO);
      fireEvent.click(await view.findByRole("tab", { name: "Changes" }, WAIT));
      fireEvent.click(await view.findByRole("button", { name: "HISTORY" }, WAIT));
      const section = await view.findByRole("region", { name: "History" }, WAIT);
      await waitFor(() => expect(section.querySelector("li")).not.toBeNull(), WAIT);
    }, TEST_TIMEOUT);

    test("is selected after a click and shows the empty text with no workspace", async () => {
      const { view } = await open();
      expect(view.getByRole("tab", { name: "Worktrees" }).getAttribute("aria-selected")).toBe("true");
      expect(view.getByRole("tab", { name: "Git branches & workspaces" }).getAttribute("aria-selected")).toBe("true");
      await within(panel()).findByText("No workspaces yet. A workspace is a git worktree with its own branch. An agent works there and does not touch your main checkout.", {}, WAIT);
      expect(view.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("false");
    }, TEST_TIMEOUT);

    test("shows the quiet loading region while the list is pending", async () => {
      const { view } = await open(async (demo) => {
        demo.client.projects.workspaces.list = () => new Promise(() => undefined);
      });
      await within(panel()).findByRole("status", {}, WAIT);
      expect(view.queryByText("No workspaces yet. A workspace is a git worktree with its own branch. An agent works there and does not touch your main checkout.")).toBeNull();
    }, TEST_TIMEOUT);

    test("shows a short message and Retry when the list fails, and Retry loads again", async () => {
      let calls = 0;
      let down = true;
      const { demo } = await open(async (demo) => {
        const real = demo.client.projects.workspaces.list.bind(demo.client.projects.workspaces);
        demo.client.projects.workspaces.list = (params) => (++calls && down ? Promise.reject(new Error("host is down")) : real(params));
      });
      await within(panel()).findByText(/host is down/, {}, WAIT);
      down = false;
      fireEvent.click(await within(panel()).findByRole("button", { name: "Retry" }, WAIT));
      await within(panel()).findByText("No workspaces yet. A workspace is a git worktree with its own branch. An agent works there and does not touch your main checkout.", {}, WAIT);
      expect(calls).toBeGreaterThanOrEqual(2);
      expect(demo).toBeDefined();
    }, TEST_TIMEOUT);

    test("lists a workspace with its name, branch and session count", async () => {
      await open(async (demo, projectId) => {
        await demo.client.projects.workspaces.create({ projectId, name: "fix-1" });
      });
      const list = await within(panel()).findByRole("list", {}, WAIT);
      const rows = within(list).getAllByRole("listitem");
      expect(rows.length).toBe(1);
      expect(within(rows[0]!).getByText("fix-1")).toBeTruthy();
      expect(rows[0]!.textContent).toContain("fix-1");
      expect(rows[0]!.textContent?.endsWith("0")).toBe(true);
    }, TEST_TIMEOUT);

    test("shows an external worktree as a read-only row under Other worktrees", async () => {
      await open(async (demo, projectId) => {
        await demo.client.projects.workspaces.create({ projectId, name: "fix-1" });
        await demo.client.projects.workspaces.create({ projectId, name: "external-x" });
      }, GIT_REPO);
      const managed = await within(panel()).findByRole("list", { name: "Workspaces" }, WAIT);
      const other = await within(panel()).findByRole("list", { name: "Other worktrees" }, WAIT);
      expect(within(panel()).getByText("Other worktrees", { selector: "span" })).toBeTruthy();
      expect(within(panel()).getByText("Made outside the app. Read-only.")).toBeTruthy();
      expect(within(managed).getByRole("button", { name: "Remove workspace fix-1" })).toBeTruthy();
      const rows = within(other).getAllByRole("listitem");
      expect(rows.length).toBe(1);
      expect(rows[0]!.hasAttribute("data-external")).toBe(true);
      expect(within(rows[0]!).getByText("external")).toBeTruthy();
      expect(rows[0]!.textContent).toContain("external-x");
      expect(rows[0]!.querySelector("[title*='external-x']")).toBeTruthy();
      expect(within(rows[0]!).queryByRole("button")).toBeNull();
    }, TEST_TIMEOUT);

    test("shows only external rows, with no empty text, when the project has no managed workspace", async () => {
      await open(async (demo, projectId) => {
        await demo.client.projects.workspaces.create({ projectId, name: "external-x" });
      }, GIT_REPO);
      const other = await within(panel()).findByRole("list", { name: "Other worktrees" }, WAIT);
      expect(within(other).getAllByRole("listitem").length).toBe(1);
      expect(within(panel()).queryByText(/No workspaces yet/)).toBeNull();
      expect(within(panel()).queryByRole("list", { name: "Workspaces" })).toBeNull();
    }, TEST_TIMEOUT);

    test("an invalidation of the projects root, which the task-folder events cause, adds the new row", async () => {
      const demo = createDemoBackend({ validate: true });
      const project = await demo.client.projects.create({ name: "Shop", repos: [SHOP] });
      const queries = createQueryClient();
      const value = { client: demo.client, mode: "demo", label: "Demo" } as const;
      const view = render(
        <QueryClientProvider client={queries}>
          <ClientProvider value={value}>
            <WorkspacesTab projectId={project.id} />
          </ClientProvider>
        </QueryClientProvider>,
      );
      await view.findByText("No workspaces yet. A workspace is a git worktree with its own branch. An agent works there and does not touch your main checkout.", {}, WAIT);
      await demo.client.projects.workspaces.create({ projectId: project.id, name: "late-1" });
      await queries.invalidateQueries({ queryKey: keys.projects.all });
      await waitFor(() => expect(view.getAllByRole("listitem").length).toBe(1), WAIT);
      expect(view.getByText("late-1")).toBeTruthy();
    }, TEST_TIMEOUT);

    test("shows the warnings of the list as one line, and no line when there is none", async () => {
      const demo = createDemoBackend({ validate: true });
      const project = await demo.client.projects.create({ name: "Shop", repos: [GIT_REPO] });
      const list = demo.client.projects.workspaces.list;
      const warned = { ...demo.client, projects: { ...demo.client.projects, workspaces: { ...demo.client.projects.workspaces, list: async (args: Parameters<typeof list>[0]) => ({ ...(await list(args)), warnings: ["repo shop: worktrees read from files (git could not be run: git not found)"] }) } } } as typeof demo.client;
      const view = render(
        <QueryClientProvider client={createQueryClient()}>
          <ClientProvider value={{ client: warned, mode: "demo", label: "Demo" } as const}>
            <WorkspacesTab projectId={project.id} />
          </ClientProvider>
        </QueryClientProvider>,
      );
      const line = await view.findByRole("status", { name: "Worktree list warnings" }, WAIT);
      expect(line.textContent).toContain("worktrees read from files (git could not be run: git not found)");
    }, TEST_TIMEOUT);

    test.each([EventType.TaskFolderCreated, EventType.TaskFolderChanged, EventType.TaskFolderRemoved])("%s invalidates the keys of the tab", (type) => {
      const roots = INVALIDATES[type]!.map((key) => key[0]);
      expect(roots).toContain(keys.projects.workspaces("p")[0]);
      expect(roots).toContain(keys.projects.workspaceStatus("p")[0]);
    });

    test("labels a project thread and its child with their bound workspace and branch", async () => {
      const { view } = await open(async (demo, projectId) => {
        await demo.client.projects.workspaces.create({ projectId, name: "repair-box", branch: "fix/account" });
        const sessionId = (await demo.client.sessions.create({ title: "Repair accounts", project: projectId, workspace: "repair-box", sessionType: COUNCIL_SESSION_TYPE })).session.id;
        await demo.client.turns.start({ sessionId, message: "delegate it" });
      }, GIT_REPO);
      const sidebar = await view.findByRole("list", { name: "Sessions" }, WAIT);
      const thread = within(sidebar).getByText("Repair accounts").closest("a")!;
      expect(within(thread).getByRole("img", { name: "Council session" })).toBeTruthy();
      const section = thread.closest('[data-slot="session-section"]')!;
      await waitFor(() => {
        const time = section.querySelector("time")!;
        const details = time.parentElement!;
        const mark = details.querySelector('[data-ai-mark]')!;
        const checkout = details.querySelector('[data-slot="project-checkout"]')!;
        expect(checkout.getAttribute("title")).toMatch(/Workspace: repair-box\nBranch: fix\/account\nWorktree:/);
        expect(checkout.className).toContain("group-hover/session-row:text-primary");
        expect(mark.parentElement?.parentElement?.contains(checkout)).toBe(true);
        expect(details.lastElementChild).toBe(time);
      }, WAIT);
      fireEvent.click(thread);
      const chat = await view.findByRole("region", { name: "Chat panel" }, WAIT);
      await waitFor(() => expect(chat.querySelector('[data-slot="git-branch-chip"]')).not.toBeNull(), WAIT);
      expect(chat.querySelector(".chat-header [data-slot=project-checkout]")).toBeNull();
      await waitFor(() => expect(section.querySelector('[data-slot="nested-agent"] [data-slot="project-checkout"]')?.getAttribute("title")).toContain("Branch: fix/account"), WAIT);
      fireEvent.click(await view.findByRole("tab", { name: "Child sessions" }, WAIT));
      const table = await view.findByRole("table", { name: "Child sessions" }, WAIT);
      await waitFor(() => expect(table.querySelector('[data-slot="project-checkout"]')?.getAttribute("title")).toMatch(/Workspace: repair-box\nBranch: fix\/account\nWorktree:/), WAIT);
    }, TEST_TIMEOUT);

    test("opens the selected session's Git history and exact worktree without changing its chat", async () => {
      const opened: string[] = [];
      const restore = setNative({
        notify: async () => undefined,
        openExternal: async () => undefined,
        pickFiles: async () => [],
        openPath: async (path) => { opened.push(path); return true; },
      });
      try {
        let worktree = "";
        let sessionId = "";
        let otherId = "";
        const { view } = await open(async (demo, projectId) => {
          await demo.client.projects.repos.add({ projectId, path: String.raw`C:\Work\second-repo` });
          const workspace = await demo.client.projects.workspaces.create({ projectId, name: "repair-box", branch: "fix/account" });
          worktree = workspace.repos.find((repo) => repo.name === "second-repo")!.path;
          sessionId = (await demo.client.sessions.create({ title: "Repair accounts", project: projectId, workspace: workspace.name })).session.id;
          otherId = (await demo.client.sessions.create({ title: "Other chat", project: projectId })).session.id;
        }, GIT_REPO);
        const sidebar = await view.findByRole("list", { name: "Sessions" }, WAIT);
        fireEvent.click(await within(sidebar).findByText("Other chat", {}, WAIT));
        await waitFor(() => expect(window.location.hash).toContain(otherId), WAIT);
        const otherRoute = window.location.hash;
        const repair = await within(sidebar).findByText("Repair accounts", {}, WAIT);
        const repairSection = repair.closest<HTMLElement>('[data-slot="session-section"]')!;
        await waitFor(() => {
          expect(repairSection.querySelector('[data-slot="project-checkout"]')?.textContent).toContain("fix/account");
          expect(within(repairSection).queryByRole("button", { name: "Open Git history: fix/account" })).toBeNull();
        }, WAIT);
        fireEvent.click(await within(repairSection).findByRole("button", { name: `Open worktree folder: ${worktree}` }, WAIT));
        expect(opened).toEqual([worktree]);
        expect(window.location.hash).toBe(otherRoute);
        fireEvent.click(repair);
        await waitFor(() => expect(window.location.hash).toContain(sessionId), WAIT);
        const branch = await within(sidebar).findByRole("button", { name: "Open Git history: fix/account" }, WAIT);
        const route = window.location.hash;
        expect(branch.closest("a")).toBeNull();
        fireEvent.click(view.getByRole("button", { name: "Hide the right sidebar" }));
        await waitUntilGone(() => document.querySelector('[data-surface="sidebar-right"]'), WAIT);
        fireEvent.click(branch);
        const timeline = await waitFor(() => {
          const found = document.querySelector('section[aria-label="History"]');
          if (found?.querySelector("li") == null) throw new Error("Git history is loading");
          return found;
        }, WAIT);
        expect(timeline.querySelector("h2")?.textContent).toBe("Repair accounts");
        expect(timeline.textContent).toContain("Initialize workspace");
        expect(timeline.textContent).toContain("fix/account");
        expect(window.location.hash).toBe(route);
        expect(window.location.hash).toContain(sessionId);
        fireEvent.click(await within(sidebar).findByText("Other chat", {}, WAIT));
        await waitFor(() => expect(window.location.hash).toContain(otherId), WAIT);
        await waitFor(() => {
          expect(document.querySelector('section[aria-label="History"] h2')?.textContent).toBe("Git history");
          expect(within(sidebar).queryByRole("button", { name: "Open Git history: fix/account" })).toBeNull();
        }, WAIT);
      } finally {
        restore();
      }
    }, TEST_TIMEOUT);

    test("groups the session worktree log with live status badges and cleans merged worktrees while preserving unmerged and dirty ones", async () => {
      await open(async (demo, projectId) => {
        const s1 = (await demo.client.sessions.create({ title: "Billing feature", project: projectId })).session.id;
        const s2 = (await demo.client.sessions.create({ title: "Search cleanup", project: projectId })).session.id;
        await demo.client.projects.workspaces.create({ projectId, name: "clean-1", parent: { kind: "session", id: s1 } });
        await demo.client.projects.workspaces.create({ projectId, name: "unmerged-1", parent: { kind: "session", id: s1 } });
        await demo.client.projects.workspaces.create({ projectId, name: "dirty-1", parent: { kind: "session", id: s2 } });
        await demo.client.projects.workspaces.create({ projectId, name: "clean-2", parent: { kind: "session", id: s2 } });
      }, GIT_REPO);

      const cleanBtn = await within(panel()).findByRole("button", { name: "Clean merged (2)" }, WAIT);
      expect(cleanBtn).toBeTruthy();

      // Open the Session worktree log details section
      const summary = within(panel()).getByText("Session worktree log");
      const details = summary.closest("details")!;
      details.open = true;
      fireEvent(details, new Event("toggle"));

      await waitFor(() => {
        const list = within(panel()).getByRole("list", { name: "Session worktree log" });
        expect(list.textContent).toContain("Billing feature");
        expect(list.textContent).toContain("Search cleanup");
        expect(list.textContent).toContain("Merged \u00b7 clean");
        expect(list.textContent).toContain("Unmerged (\u21912)");
        expect(list.textContent).toContain("Dirty");
      }, WAIT);

      // Click header Clean merged (2): removes clean-1 and clean-2, keeps unmerged-1 and dirty-1
      fireEvent.click(cleanBtn);

      await waitFor(() => {
        const managed = within(panel()).getByRole("list", { name: "Workspaces" });
        expect(managed.textContent).not.toContain("clean-1");
        expect(managed.textContent).not.toContain("clean-2");
        expect(managed.textContent).toContain("unmerged-1");
        expect(managed.textContent).toContain("dirty-1");
        expect(within(panel()).queryByRole("button", { name: /^Clean merged/ })).toBeNull();
      }, WAIT);

      // Removed entries stay in the historical session log marked as Removed
      await waitFor(() => {
        const list = within(panel()).getByRole("list", { name: "Session worktree log" });
        const cleanEntry = [...list.querySelectorAll('[data-slot="session-worktree-entry"]')].find((el) => el.textContent?.includes("clean-1"));
        expect(cleanEntry?.getAttribute("data-disposition")).toBe("removed");
        expect(cleanEntry?.textContent).toContain("Removed");
      }, WAIT);
    }, TEST_TIMEOUT);

  });
}
