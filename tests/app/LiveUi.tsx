import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { localCaller } from "@agent-harness/api";
import { createLocalClient } from "@agent-harness/client-sdk/index";
import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { PROJECT_KEY, SEGMENT_KEY, SidebarSegment, resetCurrentProject, resetSidebarSegment } from "@agent-harness/app/features/sidebar/CurrentProject";
import { runGit } from "@agent-harness/plugin-projects";

import { ANN, cleanup as stopServer, startServer } from "../api/Support";
import type { Running } from "../api/Support";
import { setFlag, resetFlags } from "@agent-harness/app/features/settings/Flags";
import { resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The whole path, with nothing scripted: the app mounted on the real host (an in-process client over the API's own dispatcher), a plugin
// that puts entries in the slots, then that plugin reloaded and unmounted under the open app. What changes on screen is what the host
// serves, through the kernel registry, `ui.contributions.list`, the SDK, `UiSync` and the slot registry. Registered by `Ui.test.tsx`.

const FIXTURE = join(import.meta.dir, "..", "kernel", "fixtures", "UiPlugin.ts");
const WAIT = { timeout: 5000 };
const link = (label: string, order: number): Record<string, unknown> => ({ slot: "app.nav.item", order, kind: "link", label, route: "/models" });
const panel = (title: string): Record<string, unknown> => ({ slot: "app.nav.item", order: 91, kind: "panel", title, blocks: [{ kind: "markdown", text: "Hello <b>from</b> the plugin" }] });

const refocus = (): void => {
  window.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
};
const navNames = (): string[] => [...document.querySelectorAll('nav[aria-label="Main"] a')].map((node) => node.getAttribute("aria-label") ?? "");

export function liveUiTests(): void {
  let running: Running;
  beforeAll(async () => {
    running = await startServer();
  });
  afterAll(stopServer);
  afterEach(() => cleanup());

  const connect = (): Connection => {
    const caller = localCaller(ANN, "default");
    const client = createLocalClient(async ({ method, params }) => {
      const out = await running.server.dispatch({ method, params, caller });
      return out.ok ? out.data : { ok: false, error: out.error };
    });
    return { mode: "browser", client, label: "the real host", dispose: () => client.close() };
  };

  describe("a plugin's entries on the real host", () => {
    test("appear in the open app, follow a reload of the plugin, and go when it is unmounted", async () => {
      const kernel = running.host.kernel;
      await kernel.mount({ id: "acme", module: FIXTURE, options: { entries: { docs: link("Acme docs", 100), board: panel("Acme board") } } } as never);
      window.location.hash = "#/models";
      const view = render(<App connection={connect()} />);

      await waitFor(() => expect(navNames()).toContain("Acme docs"), WAIT);
      expect(navNames()).toContain("Acme board");

      await kernel.replace("acme", { options: { entries: { docs: link("Acme docs v2", 100), extra: link("Acme extra", 101) } } } as never);
      refocus();
      await waitFor(() => expect(navNames()).toContain("Acme docs v2"), WAIT);
      expect(navNames()).toContain("Acme extra");
      expect(navNames()).not.toContain("Acme docs");
      expect(navNames()).not.toContain("Acme board");

      await kernel.unmount("acme");
      refocus();
      await waitUntilGone(() => (navNames().some((name) => name.startsWith("Acme")) ? {} : null), WAIT);
      expect(view.getByLabelText("Main")).toBeTruthy();
    });

    test("a note under the answer of a real chat appears, follows a reload of the plugin, and goes when it is unmounted", async () => {
      const kernel = running.host.kernel;
      const note = (text: string): Record<string, unknown> => ({ slot: "chat.turn.assistant.message.after", order: 1, kind: "markdown", text });
      await kernel.mount({ id: "acmechat", module: FIXTURE, options: { entries: { note: note("Acme note") } } } as never);
      const connection = connect();
      const { session } = await connection.client.sessions.create({});
      await connection.client.turns.start({ sessionId: session.id, message: "hi" });
      // the in-process client has no stream, so the chat is opened on a turn that has ended
      await waitFor(async () => expect((await connection.client.sessions.transcript({ sessionId: session.id })).items[0]?.turn.state).toBe("final_answer"), WAIT);
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<App connection={connection} />);
      await waitFor(() => view.getByText("hello from the fake"), WAIT);
      await waitFor(() => view.getByText("Acme note"), WAIT);

      await kernel.replace("acmechat", { options: { entries: { note: note("Acme note v2") } } } as never);
      refocus();
      await waitFor(() => view.getByText("Acme note v2"), WAIT);
      expect(view.queryByText("Acme note")).toBeNull();

      await kernel.unmount("acmechat");
      refocus();
      await waitUntilGone(() => view.queryByText("Acme note v2"), WAIT);
      expect(view.getByText("hello from the fake")).toBeTruthy();
    });

    test("a plugin whose entry the validator refuses fails to mount and puts nothing in the app", async () => {
      const kernel = running.host.kernel;
      await kernel.mount({ id: "broken", module: FIXTURE, options: { entries: { bad: { ...link("Bad", 100), icon: "skull" } } } } as never);
      expect(kernel.snapshot().plugins.find((plugin) => plugin.id === "broken")?.status).toBe("failed");
      window.location.hash = "#/models";
      render(<App connection={connect()} />);
      await waitFor(() => expect(navNames().length).toBeGreaterThan(0), WAIT);
      expect(navNames()).not.toContain("Bad");
    });
  });

  describe("the dock on the real host", () => {
    afterEach(() => {
      resetFlags();
      resetLayouts();
      window.localStorage.clear();
    });

    test("after a split a sidebar click on another session shows it in a pane at once (the pane does not wait on the address)", async () => {
      setFlag("dockEnabled", true);
      resetLayouts();
      const connection = connect();
      const one = (await connection.client.sessions.create({ title: "Dock one" })).session;
      const two = (await connection.client.sessions.create({ title: "Dock two" })).session;
      window.location.hash = `#/sessions/${one.id}`;
      const view = render(<App connection={connection} />);
      await waitFor(() => expect(view.container.querySelectorAll("[data-pane-id]")).toHaveLength(1), WAIT);
      fireEvent.keyDown(window, { key: "k", ctrlKey: true });
      const dialog = await waitFor(() => view.getByRole("dialog", { name: "Command palette" }));
      fireEvent.click(within(dialog).getByText("Split right"));
      await waitFor(() => expect(view.container.querySelectorAll("[data-pane-id]")).toHaveLength(2), WAIT);
      fireEvent.click(await view.findByRole("link", { name: /Dock two/ }, WAIT));
      await waitFor(() => expect(window.location.hash).toBe(`#/sessions/${two.id}`), WAIT);
      expect(view.container.querySelector(`[data-pane-session="${two.id}"]`)).toBeTruthy();
    });
  });

  describe("the file explorer on the real host (files.tree in a right-sidebar panel)", () => {
    let temp: string;
    let repo: string;
    let tree: Running;
    let projectId: string | undefined;
    beforeAll(async () => {
      temp = mkdtempSync(join(tmpdir(), "ui-tree-"));
      repo = join(temp, "shop");
      mkdirSync(join(repo, "src"), { recursive: true });
      writeFileSync(join(repo, "readme.md"), "never sent");
      runGit(["init", "-q", "-b", "main"], repo);
      runGit(["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "first"], repo);
      tree = await startServer({ projects: join(temp, "projects") });
    });
    afterAll(() => {
      rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    });
    afterEach(() => {
      window.localStorage.removeItem(PROJECT_KEY);
      window.localStorage.removeItem(SEGMENT_KEY);
      resetCurrentProject();
      resetSidebarSegment();
    });

    /** The app open on a project, with a sidebar panel whose list reads one level of `path`. */
    const openExplorer = async (path: string) => {
      const caller = localCaller(ANN, "default");
      const client = createLocalClient(async ({ method, params }) => {
        const out = await tree.server.dispatch({ method, params, caller });
        return out.ok ? out.data : { ok: false, error: out.error };
      });
      const connection: Connection = { mode: "browser", client, label: "the real host", dispose: () => client.close() };
      projectId ??= (await client.projects.create({ name: "Shop", repos: [repo] })).id;
      window.localStorage.setItem(PROJECT_KEY, projectId);
      window.localStorage.setItem(SEGMENT_KEY, SidebarSegment.Projects);
      resetCurrentProject();
      resetSidebarSegment();
      const block = { kind: "list", title_field: "name", source: { method: "files.tree", params: { project_id: "${project.id}", path } } };
      await tree.host.kernel.mount({ id: "explorer", module: FIXTURE, options: { entries: { files: { slot: "app.sidebar.right", order: 1, kind: "panel", title: "Files", blocks: [block] } } } } as never);
      window.location.hash = "#/models";
      return render(<App connection={connection} />);
    };

    test("lists one level of a granted folder, folders first, and never the content", async () => {
      const view = await openExplorer(repo);
      await waitFor(() => view.getByText("src"), WAIT);
      expect(view.getByText("readme.md")).toBeTruthy();
      expect(document.body.textContent).not.toContain("never sent");
      await tree.host.kernel.unmount("explorer");
    });

    test("a folder outside the granted roots is refused, and the refusal names it", async () => {
      const outside = join(temp, "elsewhere");
      mkdirSync(outside, { recursive: true });
      const view = await openExplorer(outside);
      await waitFor(() => expect(document.querySelector("[data-source-state=error]")?.textContent ?? "").toContain(outside), WAIT);
      expect(view.container.textContent).toContain("not inside a folder granted");
      await tree.host.kernel.unmount("explorer");
    });
  });
}
