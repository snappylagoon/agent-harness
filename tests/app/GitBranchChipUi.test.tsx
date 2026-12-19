import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load.
import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DEMO_HELD_BRANCH, demoHeldPath } from "@agent-harness/app/demo/GitBranches";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { COPIED_BRANCH_LABEL, COPY_BRANCH_LABEL } from "@agent-harness/app/features/chat/GitBranchRow";
import { NO_BRANCHES_TEXT, SEARCH_BRANCHES_TEXT, WAIT_FOR_AGENT_TEXT } from "@agent-harness/app/features/chat/GitBranchChipState";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";

// The git branch chip of the composer status row on the demo host. happy-dom has no layout: the geometry is proven in a real browser run, not here.

releaseDom();
setDefaultTimeout(30_000);

beforeAll(async () => {
  await Promise.all([
    import("@agent-harness/app/screens/chat/ChatScreen"),
    import("@agent-harness/app/features/layout/DockviewView"),
    import("@agent-harness/app/features/chat/PlusLists"),
  ]);
}, 60_000);
const WAIT = { timeout: 10_000 };
// a demo path that ends with "repo" is a git repo
const REPO = String.raw`C:\Work\shop-repo`;

beforeEach(() => {
  window.location.hash = "";
  resetPluginState();
  resetLayouts();
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

type Demo = ReturnType<typeof createDemoBackend>;
// the chat route mounts more than one composer (the project's other session too): the chip of the session under test
let current = "";
const chipOf = (container: HTMLElement): HTMLElement | null => container.querySelector<HTMLElement>(`[data-slot=git-branch-chip][data-session-id="${current}"]`);
const press = (element: HTMLElement): void => {
  element.focus();
  fireEvent.click(element);
};
const rowOf = (name: string): HTMLElement => document.body.querySelector<HTMLElement>(`[data-slot=git-branch-row][data-branch="${name}"]`)!;
const rowNames = (): string[] => [...document.body.querySelectorAll<HTMLElement>("[data-slot=git-branch-row]")].map((row) => row.dataset["branch"]!);

/** A chat in a project whose repo is a git repo; `workspace` binds it to a task folder, `message` starts a turn (the demo's "approve it" keeps it running). */
async function open(options: { workspace?: string; message?: string } = {}) {
  const demo: Demo = createDemoBackend({ validate: true });
  const project = await demo.client.projects.create({ name: "Shop", repos: [REPO] });
  if (options.workspace !== undefined) await demo.client.projects.workspaces.create({ projectId: project.id, name: options.workspace });
  const { session } = await demo.client.sessions.create({ project: project.id, ...(options.workspace === undefined ? {} : { workspace: options.workspace }) });
  if (options.message !== undefined) await demo.client.turns.start({ sessionId: session.id, message: options.message });
  window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
  window.location.hash = `#/sessions/${session.id}`;
  current = session.id;
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
  const chip = await waitFor(() => {
    const found = chipOf(view.container);
    if (found === null) throw new Error("no branch chip yet");
    return found;
  }, WAIT);
  return { demo, view, chip, sessionId: session.id };
}
const openPopover = async (chip: HTMLElement) => {
  press(chip);
  return waitFor(() => within(document.body).getByPlaceholderText(SEARCH_BRANCHES_TEXT), WAIT);
};

describe("the git branch chip", () => {
  test("shows the branch icon and the current branch, and its name says so", async () => {
    const { chip } = await open();
    expect(chip.textContent).toBe("main");
    expect(chip.getAttribute("aria-label")).toBe("Git branch: main");
    expect(chip.querySelector("svg")).not.toBeNull();
    expect(chip.closest("[data-slot=composer-status-row]")).not.toBeNull();
  });

  test("a chat in the project root shows the project root repo branch and can switch it", async () => {
    const { demo, chip, sessionId } = await open();
    expect(chip.textContent).toBe("main");
    await openPopover(chip);
    fireEvent.click(rowOf("feature/search"));
    await waitFor(() => expect(chipOf(document.body)!.textContent).toBe("feature/search"), WAIT);
    const api = (demo.client.sessions as unknown as { branches: { list(params: unknown): Promise<{ repos: { path: string; current: string }[] }> } }).branches;
    expect((await api.list({ sessionId })).repos).toMatchObject([{ path: REPO, current: "feature/search" }]);
  });

  test.each([
    ["a new session in the project root", undefined, "main"],
    ["a new session with a task folder picked", "fix-1", "fix-1"],
  ])("%s: opens the popover and switches the branch before the session starts", async (_name, folder, label) => {
    const demo: Demo = createDemoBackend({ validate: true });
    const project = await demo.client.projects.create({ name: "Shop", repos: [REPO] });
    if (folder !== undefined) await demo.client.projects.workspaces.create({ projectId: project.id, name: folder });
    window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
    window.location.hash = `#/projects/${project.id}/new`;
    const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
    if (folder !== undefined) {
      press(await waitFor(() => view.container.querySelector<HTMLElement>("[data-slot=task-folder-chip]") ?? Promise.reject(new Error("no task folder chip yet")), WAIT));
      fireEvent.click(await waitFor(() => within(document.body).getByRole("menuitem", { name: folder }), WAIT));
    }
    current = "";
    const chip = await waitFor(() => {
      const found = chipOf(view.container);
      if (found === null || found.textContent !== label) throw new Error("no branch chip yet");
      return found;
    }, WAIT);
    expect(chip.getAttribute("data-state")).not.toBe("read_only");
    await openPopover(chip);
    fireEvent.click(rowOf("dev"));
    await waitFor(() => expect(chipOf(document.body)!.textContent).toBe("dev"), WAIT);
    const listed = await demo.client.projects.branches.list({ projectId: project.id, ...(folder === undefined ? {} : { workspace: folder }) });
    expect(listed.repos[0]!.current).toBe("dev");
  });

  test("a host without the branch methods (older than the picker): no chip, no crash", async () => {
    const demo: Demo = createDemoBackend({ validate: true });
    const project = await demo.client.projects.create({ name: "Shop", repos: [REPO] });
    const { session } = await demo.client.sessions.create({ project: project.id });
    delete (demo.client.sessions as unknown as { branches?: unknown }).branches;
    window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
    window.location.hash = `#/sessions/${session.id}`;
    current = session.id;
    const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
    // the composer status row is there once the composer mounted; the pause lets the branch query answer `unsupported`
    await waitFor(() => expect(view.container.querySelector("[data-slot=composer-status-row]")).not.toBeNull(), WAIT);
    await new Promise((done) => setTimeout(done, 600));
    expect(chipOf(view.container)).toBeNull();
  });

  test("is not shown in a chat with no git repo", async () => {
    const demo = createDemoBackend({ validate: true });
    const { session } = await demo.client.sessions.create({});
    window.location.hash = `#/sessions/${session.id}`;
    const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
    await view.findByLabelText("Message", {}, WAIT);
    expect(chipOf(view.container)).toBeNull();
  });

  test("the popover lists the branches with a check on the current one; another worktree's branch is off and says where", async () => {
    const { chip } = await open();
    await openPopover(chip);
    expect(rowNames()[0]).toBe("main");
    expect(rowOf("main").getAttribute("data-checked")).toBe("true");
    expect(rowOf("dev").getAttribute("data-checked")).toBe("false");
    expect(rowOf(DEMO_HELD_BRANCH).getAttribute("aria-disabled")).toBe("true");
    expect(rowOf(DEMO_HELD_BRANCH).textContent).toContain(`Checked out in ${demoHeldPath(REPO)}`);
  });

  test.each([
    ["DEV", ["dev"]],
    ["nothing-like-this", []],
  ])("the search %p keeps %p", async (query, names) => {
    const { chip } = await open();
    const input = await openPopover(chip);
    fireEvent.change(input, { target: { value: query } });
    await waitFor(() => expect(rowNames()).toEqual(names));
    if (names.length === 0) expect(within(document.body).getByText(NO_BRANCHES_TEXT)).not.toBeNull();
  });

  test("the copy button writes the branch name to the clipboard", async () => {
    const { chip } = await open();
    await openPopover(chip);
    const write = spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    fireEvent.click(within(rowOf("dev")).getByRole("button", { name: COPY_BRANCH_LABEL }));
    expect(write).toHaveBeenCalledWith("dev");
  });

  test("the copy button answers with a tick and the name Copied, then the label comes back", async () => {
    const { chip } = await open();
    await openPopover(chip);
    spyOn(navigator.clipboard, "writeText").mockResolvedValue(undefined);
    fireEvent.click(within(rowOf("dev")).getByRole("button", { name: COPY_BRANCH_LABEL }));
    const done = await waitFor(() => within(rowOf("dev")).getByRole("button", { name: COPIED_BRANCH_LABEL }), WAIT);
    expect(done.getAttribute("data-copied")).toBe("true");
    expect(done.querySelector(".copy-tick-in")).not.toBeNull();
    await waitFor(() => within(rowOf("dev")).getByRole("button", { name: COPY_BRANCH_LABEL }), WAIT);
  });

  test("a pick switches: the host is called, the chip shows the new branch and the popover closes", async () => {
    const { demo, chip, sessionId } = await open();
    const switchTo = spyOn((demo.client.sessions as unknown as { branches: { switch(params: unknown): Promise<unknown> } }).branches, "switch");
    await openPopover(chip);
    fireEvent.click(rowOf("dev"));
    await waitFor(() => expect(chipOf(document.body)!.textContent).toBe("dev"), WAIT);
    expect(switchTo.mock.calls[0]![0]).toEqual({ sessionId, repo: REPO, branch: "dev" });
    await waitFor(() => expect(document.body.querySelector("[data-slot=git-branch-list]")).toBeNull(), WAIT);
  });

  test("a refused switch (dirty folder) stays open and says why", async () => {
    const { chip } = await open({ workspace: "dirty-wip" });
    await openPopover(chip);
    fireEvent.click(rowOf("dev"));
    const alert = await waitFor(() => document.body.querySelector<HTMLElement>("[data-slot=git-branch-error]")!.textContent, WAIT);
    expect(alert).toBe("Commit or stash your changes before switching branches.");
    expect(chipOf(document.body)!.textContent).toBe("dirty-wip");
  });

  test("while a turn runs the popover says to wait and every row is off", async () => {
    const { chip } = await open({ message: "approve it" });
    await openPopover(chip);
    await waitFor(() => expect(within(document.body).getByText(WAIT_FOR_AGENT_TEXT)).not.toBeNull(), WAIT);
    expect([...document.body.querySelectorAll("[data-slot=git-branch-row]")].every((row) => row.getAttribute("aria-disabled") === "true")).toBe(true);
  });

  // not validated: the protocol's transcript schema does not list the new separator kinds yet
  test("after a switch the next turn starts with a divider that says the branch changed", async () => {
    const demo = createDemoBackend();
    const project = await demo.client.projects.create({ name: "Shop", repos: [REPO] });
    const { session } = await demo.client.sessions.create({ project: project.id });
    const sessionId = session.id;
    const api = (demo.client.sessions as unknown as { branches: { switch(params: unknown): Promise<unknown> } }).branches;
    const turns = async (count: number) => waitFor(async () => expect((await demo.client.sessions.transcript({ sessionId })).items.filter((item) => item.turn.state === "final_answer").length).toBe(count), WAIT);
    await demo.client.turns.start({ sessionId, message: "first" });
    await turns(1);
    await api.switch({ sessionId, repo: REPO, branch: "dev" });
    await demo.client.turns.start({ sessionId, message: "second" });
    await turns(2);
    const items = (await demo.client.sessions.transcript({ sessionId })).items;
    expect(items[1]!.separators as readonly unknown[]).toEqual([{ kind: "branch_changed", path: REPO, from: "main", to: "dev" }]);
  });
});
