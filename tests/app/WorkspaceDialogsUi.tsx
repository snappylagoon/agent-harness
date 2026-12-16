import { afterEach, describe, expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { terminalPaneId } from "@agent-harness/app/features/layout/Layout";
import { getLayout, resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { setDockController } from "@agent-harness/app/features/layout/useDockKeys";
import { WorkspacesTab } from "@agent-harness/app/features/workspaces/WorkspacesTab";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";

// The New and Remove dialogs of the Workspaces tab on the demo host. Run by `WorkspaceDialogs.test.tsx`. happy-dom has no layout: no geometry here.

const WAIT = { timeout: 5000 };
const REPO = String.raw`C:\Work\shop-repo`;
const scope = { kind: LayoutScopeKind.Project, id: "dock" } as const;

type Demo = ReturnType<typeof createDemoBackend>;

const open = async (setup?: (demo: Demo, projectId: string) => Promise<void>, dock = true) => {
  const demo = createDemoBackend({ validate: true });
  const project = await demo.client.projects.create({ name: "Shop", repos: [REPO] });
  await setup?.(demo, project.id);
  const calls = { create: 0, input: [] as string[], approve: 0, ids: [] as string[] };
  const terminals = demo.client.terminals;
  const create = terminals.create.bind(terminals);
  const input = terminals.input.bind(terminals);
  terminals.create = (params, options) => {
    calls.create += 1;
    return create(params, options).then((terminal) => {
      calls.ids.push(terminal.id);
      return terminal;
    });
  };
  terminals.input = (params, options) => {
    calls.input.push(params.dataB64);
    return input(params, options);
  };
  const approve = demo.client.projects.workspaces.setupApprove.bind(demo.client.projects.workspaces);
  demo.client.projects.workspaces.setupApprove = (params, options) => {
    calls.approve += 1;
    return approve(params, options);
  };
  if (dock) setDockController({ scope, api: () => null });
  const value = { client: demo.client, mode: "demo", label: "Demo" } as const;
  const view = render(
    <QueryClientProvider client={createQueryClient()}>
      <ClientProvider value={value}>
        <WorkspacesTab projectId={project.id} />
      </ClientProvider>
    </QueryClientProvider>,
  );
  await view.findByRole("button", { name: "New task folder" }, WAIT);
  return { view, demo, calls, projectId: project.id };
};

const dialog = (): HTMLElement => document.querySelector<HTMLElement>('[role="dialog"]')!;

const fillCreate = async (name: string, setup?: string) => {
  const box = await within(dialog()).findByLabelText("Task folder name", {}, WAIT);
  fireEvent.change(box, { target: { value: name } });
  if (setup !== undefined) fireEvent.change(within(dialog()).getByLabelText("Setup command"), { target: { value: setup } });
};

// The base-ui checkbox is a span; the click that toggles it goes to its hidden input (the sibling inside the same label).
const tick = (label: string): void => {
  const root = within(dialog()).getByRole("checkbox", { name: label });
  fireEvent.click(root.parentElement!.querySelector("input")!);
};

const submitCreate = async () => {
  const button = within(dialog()).getByRole("button", { name: "Create" }) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false), WAIT);
  fireEvent.click(button);
};

export function workspaceDialogsTests(): void {
  afterEach(() => {
    cleanup();
    setDockController(null);
    resetLayouts();
  });

  describe("the New task folder dialog", () => {
    test("a good name shows Done with the repo result", async () => {
      const { view } = await open();
      fireEvent.click(view.getByRole("button", { name: "New task folder" }));
      await fillCreate("fix-1");
      await submitCreate();
      await within(dialog()).findByText(/Created task folder fix-1/, {}, WAIT);
    });

    test("a refusal shows the mapped message in an alert", async () => {
      const { view } = await open(async (demo) => {
        demo.client.projects.workspaces.create = () => Promise.reject(Object.assign(new Error("raw"), { name: "AgentError", code: "worktree_path_too_long", details: null }));
      });
      fireEvent.click(view.getByRole("button", { name: "New task folder" }));
      await fillCreate("fix-1");
      await submitCreate();
      const alert = await within(dialog()).findByRole("alert", {}, WAIT);
      expect(alert.textContent?.length).toBeGreaterThan(0);
      expect(within(dialog()).queryByText(/Created task folder/)).toBeNull();
    });

    test("an invalid name shows the rule and keeps Create off", async () => {
      const { view } = await open();
      fireEvent.click(view.getByRole("button", { name: "New task folder" }));
      await fillCreate("a/b");
      expect((within(dialog()).getByRole("button", { name: "Create" }) as HTMLButtonElement).disabled).toBe(true);
      expect(dialog().textContent).toContain("path separator");
    });

    test("Approve shows only with a setup command", async () => {
      const { view } = await open();
      fireEvent.click(view.getByRole("button", { name: "New task folder" }));
      await fillCreate("fix-1");
      expect(within(dialog()).queryByLabelText("Approve setup command")).toBeNull();
      fireEvent.change(within(dialog()).getByLabelText("Setup command"), { target: { value: "bun install" } });
      expect(within(dialog()).getByLabelText("Approve setup command")).toBeTruthy();
    });

    test("an approved setup is approved by the host, opens one terminal pane and types the command once", async () => {
      const { view, calls } = await open();
      fireEvent.click(view.getByRole("button", { name: "New task folder" }));
      await fillCreate("fix-1", "bun install");
      tick("Approve setup command");
      await submitCreate();
      await within(dialog()).findByText(/Created task folder fix-1/, {}, WAIT);
      expect(calls.approve).toBe(1);
      expect(calls.create).toBe(1);
      expect(calls.input.length).toBe(1);
      expect(getLayout(scope).panes[terminalPaneId(calls.ids[0]!)]).toBeDefined();
    });

    test("an unticked Approve never opens a terminal", async () => {
      const { view, calls } = await open();
      fireEvent.click(view.getByRole("button", { name: "New task folder" }));
      await fillCreate("fix-1", "bun install");
      await submitCreate();
      await within(dialog()).findByText(/setup not run, it is not approved/, {}, WAIT);
      expect(calls.approve).toBe(0);
      expect(calls.create).toBe(0);
      expect(calls.input.length).toBe(0);
    });

    test("with no dock the dialog says to open one and types nothing", async () => {
      const { view, calls } = await open(undefined, false);
      fireEvent.click(view.getByRole("button", { name: "New task folder" }));
      await fillCreate("fix-1", "bun install");
      tick("Approve setup command");
      await submitCreate();
      await within(dialog()).findByText(/Open a dock to run the setup/, {}, WAIT);
      expect(calls.input.length).toBe(0);
    });
  });

  describe("the Remove dialog", () => {
    test("a clean folder shows no blocker, no Force switch, and Remove shows the branch outcome", async () => {
      const { view } = await open(async (demo, projectId) => {
        await demo.client.projects.workspaces.create({ projectId, name: "fix-1" });
      });
      fireEvent.click(await view.findByRole("button", { name: "Remove task folder fix-1" }, WAIT));
      expect(within(dialog()).queryByRole("switch", { name: "Force remove" })).toBeNull();
      fireEvent.click(within(dialog()).getByRole("button", { name: "Remove" }));
      await within(dialog()).findByText(/branch deleted/, {}, WAIT);
    });

    test("a dirty folder lists the dirty repo and offers Force", async () => {
      const { view } = await open(async (demo, projectId) => {
        await demo.client.projects.workspaces.create({ projectId, name: "dirty-1" });
      });
      fireEvent.click(await view.findByRole("button", { name: "Remove task folder dirty-1" }, WAIT));
      expect(within(dialog()).getByText(/uncommitted changes/)).toBeTruthy();
      expect(within(dialog()).getByRole("switch", { name: "Force remove" })).toBeTruthy();
    });

    test("an in-use folder is refused and offers no Force switch", async () => {
      const { view } = await open(async (demo, projectId) => {
        await demo.client.projects.workspaces.create({ projectId, name: "busy-1" });
      });
      fireEvent.click(await view.findByRole("button", { name: "Remove task folder busy-1" }, WAIT));
      expect(within(dialog()).queryByRole("switch", { name: "Force remove" })).toBeNull();
      fireEvent.click(within(dialog()).getByRole("button", { name: "Remove" }));
      await within(dialog()).findByRole("alert", {}, WAIT);
      expect(within(dialog()).queryByRole("switch", { name: "Force remove" })).toBeNull();
    });
  });
}
