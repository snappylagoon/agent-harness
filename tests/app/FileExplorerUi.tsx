import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetRightSidebar } from "@agent-harness/app/features/surfaces/RightSidebarState";
import { clearPluginState } from "@agent-harness/app/lib/PluginState";
import { resetSession } from "@agent-harness/app/slots/Session";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The Files tab of the right sidebar on the demo host (`files.tree`): the tree of the project's folders, read-only. Registered by `Ui.test.tsx`.
// happy-dom has no layout, so what is checked is structure, state and keys, not how it looks.

const WAIT = { timeout: 5000 };
const SHOP = String.raw`C:\Work\shop`;
const API = String.raw`C:\Work\shop-api`;

const open = async () => {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  const project = await demo.client.projects.create({ name: "Shop", repos: [SHOP, API] });
  window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
  window.location.hash = `#/projects/${project.id}`;
  const view = render(<App connection={connection} />);
  await view.findByRole("tree", { name: "Project files" }, WAIT);
  return view;
};

const items = (): string[] => [...document.querySelectorAll('[role="treeitem"]:not([aria-disabled])')].map((node) => node.getAttribute("title") ?? "");
const item = (name: string): HTMLElement => document.querySelector<HTMLElement>(`[role="treeitem"][title="${name}"]`)!;
const column = (): HTMLElement | null => document.querySelector<HTMLElement>('aside[aria-label="Right sidebar"]');
const press = (target: HTMLElement, key: string): void => void fireEvent.keyDown(target, { key });

export function fileExplorerTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => {
    cleanup();
    resetSession();
    window.localStorage.clear();
    clearPluginState("app", "sidebar-right");
    resetRightSidebar();
  });

  describe("the Files tab of the right sidebar", () => {
    test("is there for a project, and the column closes and opens again", async () => {
      const view = await open();
      expect(view.getByRole("tab", { name: "Files" }).getAttribute("aria-selected")).toBe("true");
      fireEvent.click(view.getByRole("button", { name: "Hide the right sidebar" }));
      await waitUntilGone(column);
      fireEvent.click(view.getByRole("button", { name: "Show the right sidebar" }));
      await view.findByRole("tree", { name: "Project files" });
    });

    test("the tree sits inside the scrolling viewport, below the fixed header row", async () => {
      const view = await open();
      const viewport = document.querySelector<HTMLElement>('[data-slot="file-explorer-scroll"] [data-slot="scroll-area-viewport"]')!;
      expect(viewport.contains(view.getByRole("tree", { name: "Project files" }))).toBe(true);
      expect(viewport.contains(view.getByRole("button", { name: "Refresh" }))).toBe(false);
    });

    test("lists the first folder's entries, folders first, dot entries hidden", async () => {
      await open();
      await waitFor(() => expect(items()).toEqual(["docs", "locked", "src", "package.json", "README.md"]), WAIT);
    });

    test("opening a folder loads and shows its children, and closing hides them", async () => {
      await open();
      await waitFor(() => item("src"));
      fireEvent.click(item("src"));
      await waitFor(() => expect(items()).toContain("App.tsx"), WAIT);
      expect(item("src").getAttribute("aria-expanded")).toBe("true");
      fireEvent.click(item("src"));
      expect(items()).not.toContain("App.tsx");
    });

    test("opens on the project root, and the selector lists it first, then the repos", async () => {
      const view = await open();
      const trigger = view.getByRole("button", { name: "Folder" });
      expect(trigger.textContent).toBe("Project root");
      expect(trigger.getAttribute("title")).toMatch(/shop$/);
      expect(trigger.getAttribute("title")).not.toBe(SHOP);
      fireEvent.click(trigger);
      const names = (await within(document.body).findAllByRole("menuitemradio")).map((node) => node.textContent);
      expect(names).toEqual(["Project root", "shop", "shop-api"]);
    });

    test("the folder selector lists the roots, and another one swaps the tree", async () => {
      const view = await open();
      await waitFor(() => item("src"));
      fireEvent.click(item("src"));
      await waitFor(() => item("App.tsx"));
      fireEvent.click(view.getByRole("button", { name: "Folder" }));
      fireEvent.click(await within(document.body).findByRole("menuitemradio", { name: "shop-api" }));
      await waitFor(() => expect(view.getByRole("button", { name: "Folder" }).getAttribute("title")).toBe(API), WAIT);
      await waitFor(() => expect(items()).toContain("src"), WAIT);
      expect(item("src").getAttribute("aria-expanded")).toBe("false");
    });

    test("Collapse all closes every folder", async () => {
      const view = await open();
      await waitFor(() => item("src"));
      fireEvent.click(item("src"));
      await waitFor(() => item("App.tsx"));
      fireEvent.click(view.getByRole("button", { name: "Collapse all" }));
      expect(items()).not.toContain("App.tsx");
    });

    test("Refresh reads the folders again", async () => {
      const view = await open();
      await waitFor(() => item("src"));
      fireEvent.click(view.getByRole("button", { name: "Refresh" }));
      await waitFor(() => expect(items()).toContain("src"), WAIT);
    });

    test("the arrow keys move, open and close", async () => {
      await open();
      await waitFor(() => item("docs"));
      const at = (name: string): void => {
        expect(item(name).getAttribute("aria-selected")).toBe("true");
      };
      press(item("docs"), "Home");
      await waitFor(() => at("docs"));
      press(item("docs"), "ArrowDown");
      press(item("locked"), "ArrowDown");
      await waitFor(() => at("src"));
      press(item("src"), "ArrowRight");
      await waitFor(() => expect(items()).toContain("App.tsx"), WAIT);
      press(item("src"), "ArrowRight");
      await waitFor(() => at("components"));
      press(item("components"), "ArrowLeft");
      await waitFor(() => at("src"));
      press(item("src"), "ArrowLeft");
      await waitFor(() => expect(items()).not.toContain("App.tsx"));
      press(item("src"), "End");
      await waitFor(() => at("README.md"));
    });

    test("a refused folder shows a retry row, and Retry asks again", async () => {
      await open();
      await waitFor(() => item("locked"));
      fireEvent.click(item("locked"));
      const retry = await within(document.body).findByRole("button", { name: "Retry" }, WAIT);
      expect(document.querySelector('[data-status="failed"]')!.textContent).toContain("not inside a folder granted");
      fireEvent.click(retry);
      await within(document.body).findByRole("button", { name: "Retry" }, WAIT);
    });

    test("Show hidden files adds the dot entries, dimmed", async () => {
      const view = await open();
      await waitFor(() => item("src"));
      fireEvent.click(view.getByRole("button", { name: "More" }));
      fireEvent.click(await within(document.body).findByRole("menuitemcheckbox", { name: "Show hidden files" }));
      await waitFor(() => expect(items()).toContain(".tmp"));
      expect(item(".tmp").hasAttribute("data-hidden")).toBe(true);
    });

    test("the filter keeps the loaded names that match", async () => {
      const view = await open();
      await waitFor(() => item("src"));
      fireEvent.click(view.getByRole("button", { name: "Filter files" }));
      fireEvent.change(view.getByRole("textbox", { name: "Filter loaded names" }), { target: { value: "pack" } });
      await waitFor(() => expect(items()).toEqual(["package.json"]));
    });

    test("is not there for a chat outside a project", async () => {
      const demo = createDemoBackend({ validate: true });
      const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
      const { session } = await demo.client.sessions.create({});
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<App connection={connection} />);
      await view.findByLabelText("Message", {}, WAIT);
      expect(column()).toBeNull();
    });
  });

  describe("opening a file into the viewer", () => {
    const back = () => within(document.body).queryByRole("button", { name: "Back to files" });
    const openFolderFile = async (folder: string, name: string): Promise<void> => {
      await waitFor(() => item(folder));
      fireEvent.click(item(folder));
      await waitFor(() => item(name), WAIT);
    };

    test("Enter on a file opens it read-only and hides the tree", async () => {
      const view = await open();
      await openFolderFile("src", "App.tsx");
      press(item("App.tsx"), "Enter");
      await view.findByRole("button", { name: "Back to files" }, WAIT);
      expect(document.querySelector('[role="tree"]')).toBeNull();
      await waitFor(() => expect(document.querySelector('[data-testid="code-viewer"]')?.getAttribute("data-path")).toMatch(/App\.tsx$/), WAIT);
    });

    test("a double click opens a file", async () => {
      await open();
      await waitFor(() => item("package.json"));
      fireEvent.doubleClick(item("package.json"));
      await waitFor(() => expect(back()).not.toBeNull(), WAIT);
    });

    test("a single click only selects a file", async () => {
      await open();
      await waitFor(() => item("package.json"));
      fireEvent.click(item("package.json"));
      expect(item("package.json").getAttribute("aria-selected")).toBe("true");
      expect(back()).toBeNull();
    });

    test.each([
      ["Back", (): void => void fireEvent.click(back()!)],
      ["Escape", (): void => void fireEvent.keyDown(document.querySelector('[data-slot="file-viewer"]')!, { key: "Escape" })],
    ])("%s returns to the tree, open folders kept, and focuses the file's row", async (_name, leave) => {
      await open();
      await openFolderFile("src", "App.tsx");
      press(item("App.tsx"), "Enter");
      await waitFor(() => expect(back()).not.toBeNull(), WAIT);
      leave();
      await waitFor(() => expect(document.activeElement).toBe(item("App.tsx")), WAIT);
      expect(item("src").getAttribute("aria-expanded")).toBe("true");
    });

    test.each([
      ["diagram.png", "Binary file: not shown."],
      ["dump.log", "Too large to open (4.8 MB, limit 976.6 KB)."],
    ])("%s shows why it is not shown, with a Retry", async (name, message) => {
      await open();
      await openFolderFile("docs", name);
      press(item(name), "Enter");
      const retry = await within(document.body).findByRole("button", { name: "Retry" }, WAIT);
      expect(document.querySelector('[data-slot="file-viewer"]')!.textContent).toContain(message);
      fireEvent.click(retry);
      await waitFor(() => expect(document.querySelector('[data-slot="file-viewer"]')!.textContent).toContain(message), WAIT);
    });
  });
}
