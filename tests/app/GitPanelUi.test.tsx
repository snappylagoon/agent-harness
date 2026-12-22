import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import axe from "axe-core";

import { cleanup, fireEvent, releaseDom, render, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DEMO_COMMIT_MESSAGE } from "@agent-harness/app/demo/Git";
import { GIT_DIFF_EMPTY_TEXT, GitDiffPane } from "@agent-harness/app/features/git/GitDiffPane";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { resetRightSidebar } from "@agent-harness/app/features/surfaces/RightSidebarState";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { resetSession } from "@agent-harness/app/slots/Session";

releaseDom();
setDefaultTimeout(40_000);

beforeAll(async () => {
  await Promise.all([import("@agent-harness/app/screens/chat/ChatScreen"), import("@agent-harness/app/features/layout/DockviewView")]);
}, 60_000);

const WAIT = { timeout: 15_000 };
const REPO = String.raw`C:\Work\shop-repo`;
type Demo = ReturnType<typeof createDemoBackend>;

beforeEach(() => {
  window.history.replaceState(null, "", "#/chats");
  resetPluginState();
  resetLayouts();
  resetRightSidebar();
});
afterEach(() => {
  cleanup();
  resetSession();
  window.localStorage.clear();
  resetPluginState();
  resetLayouts();
  resetRightSidebar();
});

async function open() {
  const demo: Demo = createDemoBackend({ validate: true });
  const project = await demo.client.projects.create({ name: "Shop", repos: [REPO] });
  window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
  window.location.hash = `#/projects/${project.id}`;
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
  const main = await view.findByRole("tab", { name: "Git branches & workspaces" }, WAIT);
  if (main.getAttribute("aria-selected") !== "true") fireEvent.click(main);
  fireEvent.click(await view.findByRole("tab", { name: /^Changes/ }, WAIT));
  const panel = await view.findByRole("tabpanel", { name: "Changes" }, WAIT);
  await within(panel).findByRole("region", { name: "CHANGES" }, WAIT);
  return { view, demo, project, panel };
}
/** A plain timer poll. Never `expect(element)`: a failed check would serialise the whole DOM. */
async function settle(check: () => unknown): Promise<void> {
  const end = Date.now() + 15_000;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > end) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const message = (panel: HTMLElement): string | undefined => panel.querySelector<HTMLTextAreaElement>("textarea[aria-label='Commit message']")?.value;
const files = (panel: HTMLElement, section: string): string[] =>
  [...panel.querySelectorAll<HTMLElement>(`[data-section="${section}"] li[data-file]`)].map((row) => row.dataset["file"]!);
const count = (panel: HTMLElement, section: string): string => panel.querySelector(`section[data-section="${section}"] [data-slot=section-count]`)?.textContent ?? "";

describe("the Changes tab", () => {
  test("shows the staged and the other changes, the upstream line and the count badge", async () => {
    const { view, panel } = await open();
    expect(files(panel, "staged")).toEqual(["src/Feature.ts", "README.md"]);
    expect(files(panel, "changes")).toEqual(["src/index.ts", "README.md", "notes/todo.md"]);
    expect([count(panel, "staged"), count(panel, "changes")]).toEqual(["2", "3"]);
    expect(panel.querySelector("[data-slot=git-upstream]")?.textContent).toContain("Ahead 1, behind 0 of origin/main");
    await settle(() => expect(view.getByRole("tab", { name: /^Changes/ }).querySelector("[data-slot=changes-count]")?.textContent).toBe("4"));
  });

  test("stage and unstage one file move it between the sections", async () => {
    const { panel } = await open();
    fireEvent.click(within(panel).getByRole("button", { name: "Stage src/index.ts" }));
    await settle(() => expect(files(panel, "staged")).toContain("src/index.ts"));
    expect(files(panel, "changes")).toEqual(["README.md", "notes/todo.md"]);
    fireEvent.click(within(panel).getByRole("button", { name: "Unstage src/index.ts" }));
    await settle(() => expect(files(panel, "staged")).not.toContain("src/index.ts"));
  });

  test("the filter and the search narrow the list", async () => {
    const { panel } = await open();
    fireEvent.click(within(panel).getByRole("button", { name: /^Filter:/ }));
    fireEvent.click(await within(document.body).findByRole("menuitemradio", { name: /^Untracked/ }, WAIT));
    await settle(() => expect(files(panel, "changes")).toEqual(["notes/todo.md"]));
    expect(panel.querySelector('section[data-section="staged"]') === null).toBe(true);
    fireEvent.click(within(panel).getByRole("button", { name: "Search changes" }));
    fireEvent.change(within(panel).getByLabelText("Search changes by path"), { target: { value: "zzz" } });
    await within(panel).findByText("No files match.", {}, WAIT);
  });

  test("the tree view groups by folder", async () => {
    const { panel } = await open();
    fireEvent.click(within(panel).getByRole("button", { name: "Tree view" }));
    await settle(() => expect(panel.querySelector('[data-folder="changes:src"]') !== null).toBe(true));
    fireEvent.click(within(panel.querySelector('[data-folder="changes:src"]') as HTMLElement).getByRole("button"));
    await settle(() => expect(files(panel, "changes")).toEqual(["notes/todo.md", "README.md"]));
  });

  test("generate fills the message, Commit clears the staged section", async () => {
    const { panel } = await open();
    fireEvent.click(within(panel).getByRole("button", { name: "Generate commit message" }));
    await settle(() => expect(message(panel)).toBe(DEMO_COMMIT_MESSAGE));
    fireEvent.click(within(panel).getByRole("button", { name: "Commit" }));
    await settle(() => expect(panel.querySelector('section[data-section="staged"]') === null).toBe(true));
    expect(message(panel)).toBe("");
    await settle(() => expect(within(panel).queryByRole("button", { name: "+ Stage All" }) !== null).toBe(true));
  });

  test("with nothing staged the primary button is Stage All", async () => {
    const { panel } = await open();
    fireEvent.click(within(panel).getByRole("button", { name: "Unstage all" }));
    const stage = await within(panel).findByRole("button", { name: "+ Stage All" }, WAIT);
    fireEvent.click(stage);
    await settle(() => expect(panel.querySelector('section[data-section="changes"]') === null).toBe(true));
  });

  test("discard asks first; Cancel keeps the file and Discard removes it", async () => {
    const { panel } = await open();
    fireEvent.click(within(panel).getByRole("button", { name: "Discard changes to src/index.ts" }));
    const dialog = await within(document.body).findByRole("alertdialog", {}, WAIT);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await settle(() => expect(document.body.querySelector('[role="alertdialog"]') === null).toBe(true));
    expect(files(panel, "changes")).toContain("src/index.ts");
    fireEvent.click(within(panel).getByRole("button", { name: "Discard changes to src/index.ts" }));
    fireEvent.click(within(await within(document.body).findByRole("alertdialog", {}, WAIT)).getByRole("button", { name: "Discard" }));
    await settle(() => expect(files(panel, "changes")).not.toContain("src/index.ts"));
  });

  test("a turn in progress is told in plain words", async () => {
    const { panel, demo, project } = await open();
    const { session } = await demo.client.sessions.create({ project: project.id });
    await demo.client.turns.start({ sessionId: session.id, message: "hello" });
    const real = demo.client.git.stage;
    demo.client.git.stage = (async () => { throw Object.assign(new Error("raw"), { code: "turn_in_progress" }); }) as typeof real;
    fireEvent.click(within(panel).getByRole("button", { name: "Stage src/index.ts" }));
    await settle(() => expect(panel.querySelector('[role="alert"]')?.textContent).toBeTruthy());
  });

  test("creates a branch from the switcher and shows a bad name as an error", async () => {
    const { panel, demo, project } = await open();
    fireEvent.click(await within(panel).findByRole("button", { name: /^Git branch: / }, WAIT));
    const field = await within(document.body).findByLabelText("New branch name", {}, WAIT);
    fireEvent.change(field, { target: { value: "bad..name" } });
    fireEvent.click(await within(document.body).findByRole("button", { name: /Create branch…/ }, WAIT));
    await settle(() => expect(document.body.querySelector("form [role=alert]")?.textContent).toContain("Invalid branch name"));
    fireEvent.change(field, { target: { value: "feature/new" } });
    fireEvent.click(await within(document.body).findByRole("button", { name: /Create branch…/ }, WAIT));
    await settle(() => expect(document.body.querySelector("form[aria-label='Create branch…']") === null).toBe(true));
    expect((await demo.client.git.status({ target: { projectId: project.id } })).repos[0]?.branch).toBe("feature/new");
  });

  test("a click on a file opens its diff in the dock, once", async () => {
    const { view, panel } = await open();
    fireEvent.click(within(panel).getByRole("button", { name: "Open unstaged diff of src/index.ts" }));
    await settle(() => expect(view.container.querySelector("[data-slot=git-diff-pane]") !== null).toBe(true));
    fireEvent.click(within(panel).getByRole("button", { name: "Open unstaged diff of src/index.ts" }));
    expect(view.container.querySelectorAll("[data-slot=git-diff-pane]")).toHaveLength(1);
  });

  test("has no axe violations", async () => {
    const { panel } = await open();
    const results = await axe.run(panel, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((one) => `${one.id}: ${one.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
  });
});

describe("GitDiffPane", () => {
  async function mount(scope: "staged" | "unstaged" | "all", path: string | null) {
    const demo: Demo = createDemoBackend({ validate: true });
    const project = await demo.client.projects.create({ name: "Shop", repos: [REPO] });
    const view = render(
      <QueryClientProvider client={createQueryClient()}><ClientProvider value={{ client: demo.client, mode: "demo", label: "Demo" }}><GitDiffPane target={{ projectId: project.id }} repo={REPO} scope={scope} path={path} /></ClientProvider></QueryClientProvider>,
    );
    return view;
  }

  test("shows the diff of one file", async () => {
    const view = await mount("unstaged", "src/index.ts");
    await settle(() => expect(view.container.querySelector("[data-slot=git-diff-pane]")?.textContent).toContain("src/index.ts"));
    await settle(() => expect(view.container.querySelector("li[data-file]") !== null).toBe(true));
  });

  test("shows every file of a scope with its path", async () => {
    const view = await mount("staged", null);
    await settle(() => expect([...view.container.querySelectorAll("li[data-file]")].map((one) => (one as HTMLElement).dataset["file"])).toEqual(["src/Feature.ts", "README.md"]));
  });

  test("says so when the scope has no change, and has no axe violations", async () => {
    const view = await mount("unstaged", "src/none.ts");
    await view.findByText(GIT_DIFF_EMPTY_TEXT, {}, WAIT);
    const results = await axe.run(view.container, { runOnly: ["wcag2a", "wcag2aa"], rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((one) => one.id)).toEqual([]);
  });
});
