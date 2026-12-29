import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { TurnMessages } from "@agent-harness/app/features/chat/TurnMessages";
import { THEME_KEY } from "@agent-harness/app/features/theme/Theme";
import { viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import { notifyError } from "@agent-harness/app/lib/Toast";
import { AgentError } from "@agent-harness/client-sdk";

import { cleanup, fireEvent, pressTab, render, waitFor, waitUntilGone, within } from "./Dom";


const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

const open = (hash: string, connection = demoConnection()) => {
  window.location.hash = hash;
  return { view: render(<App connection={connection} />), connection };
};

const rootClasses = (): string[] => [...document.documentElement.classList];
const setSystemDark = (dark: boolean): void => {
  window.matchMedia = ((query: string) => ({ matches: dark && query.includes("dark"), media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
};
const palette = async (view: ReturnType<typeof render>) => {
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  return await waitFor(() => view.getByRole("dialog", { name: "Command palette" }));
};

export function foundationTests(): void {
  beforeEach(() => {
    window.location.hash = "";
    window.localStorage.clear();
    document.documentElement.className = "";
  });
  afterEach(() => cleanup());

  describe("shell", () => {
    test("the sidebar bar marks the open screen, and the demo plugin's panel follows the Options menu", async () => {
      const ui = open("#/models");
      fireEvent.click(await ui.view.findByRole("button", { name: "Settings" }));
      const nav = within(await within(document.body).findByRole("menu", { name: "Main" }));
      await waitFor(() => expect(nav.getAllByRole("menuitem").map((item) => item.textContent)).toContain("Demo panel"));
      expect(nav.getByRole("menuitem", { name: "Models and usage" }).getAttribute("aria-current")).toBe("page");
      expect(ui.view.getByLabelText("Settings").getAttribute("aria-current")).toBeNull();
    });

  });

  describe("theme menu", () => {
    test("one icon button opens a menu of Light, Dark and System with the current one checked", async () => {
      window.localStorage.setItem(THEME_KEY, "dark");
      const ui = open("#/sessions");
      fireEvent.click(await ui.view.findByRole("button", { name: "Settings" }));
      const button = await within(document.body).findByRole("menuitem", { name: "Theme" });
      expect(button.getAttribute("data-theme-choice")).toBe("dark");
      fireEvent.click(button);
      const items = await waitFor(() => within(document.body).getAllByRole("menuitemradio"));
      expect(items.map((item) => [item.textContent, item.getAttribute("aria-checked")])).toEqual([["Light", "false"], ["Dark", "true"], ["System", "false"]]);
      fireEvent.keyDown(within(document.body).getByRole("menu", { name: "Main" }), { key: "Escape" });
      await waitUntilGone(() => document.body.querySelector('[role=menu][aria-label="Main"]'));
    });

    test.each([
      ["Dark", "system", false, ["dark"], "dark"],
      ["Light", "system", true, ["light"], "light"],
      ["System", "light", true, ["dark"], "system"],
      ["System", "dark", false, ["light"], "system"],
    ] as const)("%s from %s (system dark=%p) sets the root class %p and keeps %p", async (label, from, systemDark, classes, stored) => {
      window.localStorage.setItem(THEME_KEY, from);
      setSystemDark(systemDark);
      const ui = open("#/sessions");
      fireEvent.click(await ui.view.findByRole("button", { name: "Settings" }));
      fireEvent.click(await within(document.body).findByRole("menuitem", { name: "Theme" }));
      pressTab(await waitFor(() => within(document.body).getByRole("menuitemradio", { name: label })));
      await waitFor(() => expect(rootClasses()).toEqual([...classes]));
      expect(window.localStorage.getItem(THEME_KEY)).toBe(stored);
    });

    test("a stored choice is applied at start; a blocked storage falls back to the system", async () => {
      window.localStorage.setItem(THEME_KEY, "dark");
      setSystemDark(false);
      open("#/sessions");
      await waitFor(() => expect(rootClasses()).toEqual(["dark"]));
      cleanup();
      const storage = Object.getOwnPropertyDescriptor(window, "localStorage")!;
      Object.defineProperty(window, "localStorage", {
        configurable: true,
        get: () => {
          throw new Error("blocked");
        },
      });
      try {
        open("#/sessions");
        await waitFor(() => expect(rootClasses()).toEqual(["light"]));
      } finally {
        Object.defineProperty(window, "localStorage", storage);
      }
    });
  });

  describe("command palette", () => {
    test("Ctrl+K lists the screens of the route table and the actions; typing filters; choosing goes there", async () => {
      const ui = open("#/sessions");
      const dialog = within(await palette(ui.view));
      expect(dialog.getAllByRole("option").map((option) => option.textContent)).toEqual(expect.arrayContaining(["Sessions", "Models and usage", "New session"]));
      fireEvent.change(dialog.getByPlaceholderText("Type a command or a session title"), { target: { value: "mod" } });
      await waitUntilGone(() => dialog.queryByText("Sessions"));
      fireEvent.click(dialog.getByText("Models and usage"));
      await waitFor(() => expect(window.location.hash).toBe("#/models"));
      await waitUntilGone(() => ui.view.queryByRole("dialog"));
    });

    test("a session is found by its title and opened", async () => {
      const connection = demoConnection();
      await connection.client.sessions.create({ title: "Budget review" });
      const { session } = await connection.client.sessions.create({ title: "Travel plan" });
      const ui = open("#/models", connection);
      const dialog = within(await palette(ui.view));
      await waitFor(() => dialog.getByText("Travel plan"));
      fireEvent.change(dialog.getByPlaceholderText("Type a command or a session title"), { target: { value: "travel" } });
      await waitUntilGone(() => dialog.queryByText("Budget review"));
      fireEvent.click(dialog.getByText("Travel plan"));
      await waitFor(() => expect(window.location.hash).toBe(`#/chats/sessions/${session.id}`));
    });

    test("New session opens the landing with its composer; Toggle theme flips the theme", async () => {
      setSystemDark(false);
      const ui = open("#/models");
      fireEvent.click(within(await palette(ui.view)).getByText("New session"));
      await waitFor(() => ui.view.getByLabelText("Message"));
      await waitFor(() => expect(window.location.hash).toBe("#/chats/new"));
      fireEvent.click(within(await palette(ui.view)).getByText("Toggle theme"));
      await waitFor(() => expect(rootClasses()).toEqual(["dark"]));
    });
  });

  describe("toast", () => {
    test("notifyError shows the mapped text, and nothing for a canceled call", async () => {
      const ui = open("#/sessions");
      expect(notifyError(new AgentError({ code: "aborted", message: "stop" }))).toBeNull();
      expect(notifyError(new AgentError({ code: "network_error", message: "down" }))).toBe("The engine cannot be reached. Check that it is running.");
      await waitFor(() => ui.view.getByText("The engine cannot be reached. Check that it is running."));
      expect(ui.view.queryByText("stop")).toBeNull();
    });
  });

  describe("chat adapter", () => {
    test("a real turn renders through Message, Trace and CodeBlock, the tool call opening to its input", async () => {
      const demo = createDemoBackend({ validate: true });
      const { session } = await demo.client.sessions.create({ title: "t" });
      const started = await demo.client.turns.start({ sessionId: session.id, message: "use a tool please" });
      for await (const _line of demo.client.turns.follow({ sessionId: session.id, turnId: started.turn!.id })) {
        void _line;
      }
      const transcript = await demo.client.sessions.transcript({ sessionId: session.id });
      const ui = render(<TurnMessages view={{ ...viewOfTranscript(transcript.items[0]!), reasoning: "first I think" }} />);
      expect(ui.getByText("use a tool please")).toBeTruthy();
      fireEvent.click(ui.container.querySelector("[data-slot=work-drawer-trigger]")!);
      expect(ui.getByText("Thought")).toBeTruthy();
      const line = ui.container.querySelector("[data-tool] [data-slot=trace-title]")!;
      expect(line.textContent).toMatch(/^Ran /);
      fireEvent.click(line);
      await waitFor(() => expect(ui.container.querySelector("[data-slot=code-block-content]")).not.toBeNull());
    });
  });
}
