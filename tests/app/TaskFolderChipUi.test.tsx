import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load.
import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { dispatchTaskFolderPick } from "@agent-harness/app/features/chat/TaskFolderChip";
import { TaskFolderPickEventKind } from "@agent-harness/app/features/chat/TaskFolderChipState";

import { type } from "./ComposerUi";

// The task folder chip of the composer footer on the demo host. happy-dom has no layout: the compact rule is checked as the class only; the geometry
// (icon only under the container threshold, one footer row) is proven in a real browser run (wt6e).

releaseDom();
setDefaultTimeout(30_000);

// The lazy chunks of the chat load once up front, as Ui.test.tsx does: a cold chunk is slower than a wait.
beforeAll(async () => {
  await Promise.all([
    import("@agent-harness/app/screens/chat/ChatScreen"),
    import("@agent-harness/app/screens/sessions/NewSessionScreen"),
    import("@agent-harness/app/features/layout/DockviewView"),
    import("@agent-harness/app/features/chat/PlusLists"),
  ]);
}, 60_000);
const WAIT = { timeout: 10_000 };
const SHOP = String.raw`C:\Work\shop`;

beforeEach(() => {
  window.location.hash = "";
  resetPluginState();
  resetLayouts();
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  dispatchTaskFolderPick({ kind: TaskFolderPickEventKind.Started });
});

// The chat route can mount a second composer (another session): a test looks for the chip in the state it expects.
const chipOf = (container: HTMLElement, state?: string): HTMLElement | null => container.querySelector<HTMLElement>(`[data-slot=task-folder-chip]${state === undefined ? "" : `[data-state=${state}]`}`);

/** base-ui opens the menu of a focused trigger on the click (the same as ComposerUi.tsx). */
const press = (element: HTMLElement): void => {
  element.focus();
  fireEvent.click(element);
};
const waitChip = (container: HTMLElement, state?: string): Promise<HTMLElement> =>
  waitFor(() => {
    const found = chipOf(container, state);
    if (found === null) throw new Error(`no chip${state === undefined ? "" : ` in state ${state}`} yet`);
    return found;
  }, WAIT);

async function open(hashOf: (projectId: string, sessionId: string) => string, setup?: (demo: ReturnType<typeof createDemoBackend>, projectId: string) => Promise<string>) {
  const demo = createDemoBackend({ validate: true });
  const project = await demo.client.projects.create({ name: "Shop", repos: [SHOP] });
  const sessionId = (await setup?.(demo, project.id)) ?? "";
  window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
  window.location.hash = hashOf(project.id, sessionId);
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
  return { demo, view, projectId: project.id };
}

const bound = async (demo: ReturnType<typeof createDemoBackend>, projectId: string): Promise<string> => {
  await demo.client.projects.workspaces.create({ projectId, name: "fix-1" });
  return (await demo.client.sessions.create({ project: projectId, workspace: "fix-1" })).session.id;
};

describe("the task folder chip", () => {
  test("is not shown without a project", async () => {
    const demo = createDemoBackend({ validate: true });
    window.location.hash = "#/sessions";
    const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
    await view.findByLabelText("Message", {}, WAIT);
    expect(chipOf(view.container)).toBeNull();
  });

  test("new session: the menu lists Project root and the folder; a pick reaches sessions.create with project and workspace", async () => {
    const { demo, view, projectId } = await open(
      (id) => `#/projects/${id}/new`,
      async (given, id) => (await given.client.projects.workspaces.create({ projectId: id, name: "fix-1" }), ""),
    );
    const create = spyOn(demo.client.sessions, "create");
    const chip = await waitChip(view.container);
    expect(chip.getAttribute("data-state")).toBe("draft");
    press(chipOf(view.container)!);
    await waitFor(() => within(document.body).getByRole("menuitem", { name: "Project root" }), WAIT);
    fireEvent.click(within(document.body).getByRole("menuitem", { name: "fix-1" }));
    await waitFor(() => expect(chipOf(view.container)!.getAttribute("data-state")).toBe("draft_picked"));
    type(view.getByLabelText("Message"), "hello");
    fireEvent.click(view.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(create).toHaveBeenCalled(), WAIT);
    expect(create.mock.calls[0]![0]).toMatchObject({ project: projectId, workspace: "fix-1" });
  }, 20000);

  test("the label is always shown (truncated, never hidden) and the full text is in the accessible name", async () => {
    const { view } = await open((id) => `#/projects/${id}/new`);
    const chip = await waitChip(view.container);
    expect(chip.querySelector("span")!.className).toContain("truncate");
    expect(chip.querySelector("span")!.className).not.toContain("hidden");
    expect(chip.closest("[data-slot=composer-status-row]")).not.toBeNull();
    expect(chip.getAttribute("aria-label")).toContain("Shop project root");
  });

  test.each(["Recreate", "Unbind"])("Missing: the %s item calls its method", async (item) => {
    const { demo, view } = await open(
      (_id, sessionId) => `#/sessions/${sessionId}`,
      async (given, projectId) => {
        const sessionId = await bound(given, projectId);
        await given.client.projects.workspaces.remove({ projectId, name: "fix-1" });
        return sessionId;
      },
    );
    const recreate = spyOn(demo.client.projects.workspaces, "recreate");
    const unbind = spyOn(demo.client.sessions.project, "unbind");
    const chip = await waitChip(view.container, "missing");
    expect(chip.textContent).toContain("Missing");
    press(chip);
    fireEvent.click(await waitFor(() => within(document.body).getByRole("menuitem", { name: item }), WAIT));
    await waitFor(() => expect((item === "Recreate" ? recreate : unbind).mock.calls.length).toBe(1), WAIT);
  }, 20000);

  test("Read-only: a second session in the same folder shows the label", async () => {
    const { view } = await open(
      (_id, sessionId) => `#/sessions/${sessionId}`,
      async (demo, projectId) => {
        await bound(demo, projectId);
        // the demo breaks a tie of the creation time by the id text ("session-10" before "session-9"), so the second session is made a tick later
        await new Promise((resolve) => setTimeout(resolve, 20));
        return (await demo.client.sessions.create({ project: projectId, workspace: "fix-1" })).session.id;
      },
    );
    expect((await waitChip(view.container, "read_only")).textContent).toContain("Read-only");
  }, 20000);
});
