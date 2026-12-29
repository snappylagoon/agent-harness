import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { excludedProjectContextFiles } from "@agent-harness/protocol/ProjectContextKind";
import { RECENT_SESSIONS } from "@agent-harness/app/screens/sessions/Recent";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";


const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

const open = (hash: string, connection = demoConnection()) => {
  window.location.hash = hash;
  return { view: render(<App connection={connection} />), connection };
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function seed(connection: Connection, count: number): Promise<string[]> {
  const ids: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    ids.push((await connection.client.sessions.create({ title: `s${index}` })).session.id);
    await pause(5);
  }
  return ids;
}

const quickPicks = (view: ReturnType<typeof render>): string[] => within(view.container.querySelector("[data-slot=item-group]") as HTMLElement).getAllByRole("listitem").map((item) => item.querySelector("[data-slot=item-title]")!.textContent ?? "");

export function landingTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => cleanup());

  describe("new-session landing", () => {
    test("it shows the shimmering title, the version and the empty state", async () => {
      const ui = open("#/sessions");
      const title = await ui.view.findByRole("heading", { name: "Agent Harness", level: 2 });
      expect(title.className).toContain("shimmer-text");
      expect(ui.view.getByText("v0.0.0-dev")).toBeTruthy();
      await waitFor(() => ui.view.getByText("No sessions yet"));
      expect(ui.view.getByLabelText("Message")).toBeTruthy();
    });

    test("the last used sessions come most recent first, and no more than the cap", async () => {
      const connection = demoConnection();
      const ids = await seed(connection, RECENT_SESSIONS + 2);
      await connection.client.turns.start({ sessionId: ids[0]!, message: "back to the first" });
      const ui = open("#/sessions", connection);
      await waitFor(() => expect(quickPicks(ui.view)).toHaveLength(RECENT_SESSIONS));
      expect(quickPicks(ui.view)[0]).toBe("s1");
      expect(quickPicks(ui.view)[1]).toBe(`s${RECENT_SESSIONS + 2}`);
    });

    test("clicking a recent session opens its chat", async () => {
      const connection = demoConnection();
      const [id] = await seed(connection, 1);
      const ui = open("#/sessions", connection);
      fireEvent.click(await waitFor(() => within(document.querySelector<HTMLElement>("[data-slot=item-group]")!).getByText("s1")));
      await waitFor(() => expect(window.location.hash).toBe(`#/chats/sessions/${id}`));
    });

    test("All sessions links to the full list", async () => {
      const ui = open("#/sessions");
      expect((await ui.view.findByText("All sessions")).getAttribute("href")).toBe("#/sessions/all");
    });

    test("the first message creates the session with the chosen model and reasoning level, starts its turn and opens it", async () => {
      const ui = open("#/sessions");
      fireEvent.click(await ui.view.findByLabelText("Choose model"));
      fireEvent.click(await waitFor(() => within(document.body).getByRole("button", { name: "demo" })));
      fireEvent.click(within(document.body).getByRole("button", { name: "Demo Careful" }));
      fireEvent.keyDown(within(document.body).getByLabelText("Reasoning level"), { key: "End" });
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
      fireEvent.change(ui.view.getByLabelText("Message"), { target: { value: "hello from the landing" } });
      fireEvent.click(ui.view.getByLabelText("Send"));
      await waitFor(() => expect(window.location.hash).toMatch(/^#\/chats\/sessions\/[\w-]{8,64}$/));
      const [created] = (await ui.connection.client.sessions.list({})).items;
      expect(created!.labels).toEqual({ model: "demo:careful", reasoning: "xhigh" });
      const transcript = await ui.connection.client.sessions.transcript({ sessionId: created!.id });
      expect(transcript.items).toHaveLength(1);
      await waitFor(() => ui.view.getByText("You said: hello from the landing"), { timeout: 3000 });
    });

    test("removed project context is saved on the session created by the first message", async () => {
      const connection = demoConnection();
      const project = await connection.client.projects.create({ name: "Context choices", repos: ["C:/demo/alpha", "C:/demo/beta"] });
      const files = (await connection.client.projects.get({ projectId: project.id })).projectContext!.contextFiles;
      const ui = open(`#/projects/${project.id}/new`, connection);
      fireEvent.click(await ui.view.findByRole("button", { name: `Remove ${files[0]} from context` }));
      fireEvent.change(await ui.view.findByLabelText("Message"), { target: { value: "Use the remaining context" } });
      fireEvent.click(ui.view.getByLabelText("Send"));
      await waitFor(async () => {
        const sessions = (await connection.client.sessions.list({})).items;
        expect(sessions.some((session) => excludedProjectContextFiles(session.labels).includes(files[0]!))).toBe(true);
      });
    });

    test("a first message with no model chosen still records the model the session runs on (its sidebar row names it)", async () => {
      const ui = open("#/sessions");
      fireEvent.change(await ui.view.findByLabelText("Message"), { target: { value: "no choice made" } });
      fireEvent.click(ui.view.getByLabelText("Send"));
      await waitFor(() => expect(window.location.hash).toMatch(/^#\/chats\/sessions\/[\w-]{8,64}$/));
      await waitFor(async () => expect((await ui.connection.client.sessions.list({})).items[0]!.labels).toEqual({ model: "demo:fast" }));
    });

    test("a first message whose turn fails to start is retried on the session it created: no second session is made", async () => {
      const connection = demoConnection();
      const start = connection.client.turns.start.bind(connection.client.turns);
      let failing = true;
      (connection.client.turns as { start: typeof start }).start = async (params) => {
        if (failing) {
          throw new Error("the engine refused the turn");
        }
        return start(params);
      };
      const ui = open("#/sessions", connection);
      fireEvent.change(await ui.view.findByLabelText("Message"), { target: { value: "hello there" } });
      fireEvent.click(ui.view.getByLabelText("Send"));
      await waitFor(() => expect((ui.view.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("hello there"));
      await waitFor(async () => expect((await connection.client.sessions.list({})).items).toHaveLength(1));
      failing = false;
      fireEvent.click(ui.view.getByLabelText("Send"));
      await waitFor(() => expect(window.location.hash).toMatch(/^#\/chats\/sessions\/[\w-]{8,64}$/), { timeout: 3000 });
      expect((await connection.client.sessions.list({})).items).toHaveLength(1);
    });

    test("the palette's new-session address keeps the landing and drops the query", async () => {
      const ui = open("#/sessions?new=1");
      await ui.view.findByLabelText("Message");
      await waitFor(() => expect(window.location.hash).toBe("#/chats/new"));
    });
  });

  describe("chat header", () => {
    test("the session selector lists the sessions, marks the current one, filters by typing and navigates", async () => {
      const connection = demoConnection();
      const [first, second] = await seed(connection, 2);
      const ui = open(`#/sessions/${second}`, connection);
      fireEvent.click(await ui.view.findByRole("button", { name: "Choose a session" }));
      const list = await waitFor(() => within(document.body).getByRole("listbox"));
      expect(await within(list).findByRole("option", { name: "s1" })).toBeTruthy();
      expect(within(list).getByRole("option", { name: "All sessions" })).toBeTruthy();
      expect(within(list).getByRole("option", { name: "s2" }).getAttribute("data-checked")).toBe("true");
      fireEvent.change(within(document.body).getByLabelText("Search sessions"), { target: { value: "s1" } });
      await waitUntilGone(() => within(list).queryByText("s2"));
      fireEvent.click(within(list).getByText("s1"));
      await waitFor(() => expect(window.location.hash).toBe(`#/chats/sessions/${first}`));
    });

    test("pinning from the picker updates the sidebar", async () => {
      const connection = demoConnection();
      const [, second] = await seed(connection, 2);
      const ui = open(`#/sessions/${second}`, connection);
      fireEvent.click(await ui.view.findByRole("button", { name: "Choose a session" }));
      const list = await within(document.body).findByRole("listbox");
      fireEvent.contextMenu(await within(list).findByRole("option", { name: "s1" }));
      fireEvent.click(await within(document.body).findByRole("menuitem", { name: "Pin session" }));
      const sidebar = document.querySelector<HTMLElement>("[data-slot=sidebar]")!;
      const pin = await within(sidebar).findByLabelText("Pinned session");
      expect(pin.closest("a")?.textContent).toContain("s1");
    });

    test("right-clicking a session option opens its actions and renames the clicked session", async () => {
      const connection = demoConnection();
      const [first, second] = await seed(connection, 2);
      const ui = open(`#/sessions/${second}`, connection);
      fireEvent.click(await ui.view.findByRole("button", { name: "Choose a session" }));
      const list = await within(document.body).findByRole("listbox");
      const option = await within(list).findByRole("option", { name: "s1" });
      expect(option.querySelector("time")).not.toBeNull();
      const before = window.location.hash;
      fireEvent.contextMenu(option);
      const menu = await within(document.body).findByRole("menu", { name: "Actions for s1" });
      expect(window.location.hash).toBe(before);
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Rename" }));
      const dialog = await within(document.body).findByRole("dialog", { name: "Rename session" });
      const name = within(dialog).getByRole("textbox", { name: "Name" }) as HTMLInputElement;
      expect(name.value).toBe("s1");
      fireEvent.change(name, { target: { value: "Renamed from the picker" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(async () => expect((await connection.client.sessions.get({ sessionId: first! })).session.title).toBe("Renamed from the picker"));
      expect(window.location.hash).toBe(before);
    });

    test("the selector's All sessions entry opens the full list", async () => {
      const connection = demoConnection();
      const [id] = await seed(connection, 1);
      const ui = open(`#/sessions/${id}`, connection);
      fireEvent.click(await ui.view.findByRole("button", { name: "Choose a session" }));
      fireEvent.click(await waitFor(() => within(document.body).getByText("All sessions")));
      await waitFor(() => expect(window.location.hash).toBe("#/sessions/all"));
    });

    test("the New session button goes to the landing", async () => {
      const connection = demoConnection();
      const [id] = await seed(connection, 1);
      const ui = open(`#/sessions/${id}`, connection);
      fireEvent.click(await ui.view.findByRole("button", { name: "New session" }));
      await waitFor(() => expect(window.location.hash).toBe("#/chats/new"));
      await ui.view.findByRole("heading", { name: "Agent Harness", level: 2 });
    });
  });

  describe("layout", () => {
    test.each([
      ["a screen with padding scrolls inside the shell", "#/models", true],
      ["a full-bleed screen (the landing) lays itself out", "#/sessions", false],
      ["a full-bleed screen (the chat) lays itself out", "#/sessions/{id}", false],
    ])("%s", async (_name, hash, padded) => {
      const connection = demoConnection();
      const [id] = await seed(connection, 1);
      const ui = open(hash.replace("{id}", id!), connection);
      await waitFor(() => expect(ui.view.container.querySelector("[data-slot=sidebar-inset]")).not.toBeNull());
      const inset = ui.view.container.querySelector("[data-slot=sidebar-inset]")!;
      await waitFor(() => expect(inset.querySelector("section, h2")).not.toBeNull());
      expect(inset.querySelector(".overflow-auto.px-4.py-4") !== null).toBe(padded);
    });

    test("the history is padded by the composer's measured height, plus 16 px", async () => {
      const connection = demoConnection();
      const [id] = await seed(connection, 1);
      const globals = globalThis as unknown as { ResizeObserver?: unknown };
      const previousObserver = globals.ResizeObserver;
      const proto = HTMLElement.prototype;
      const previousHeight = Object.getOwnPropertyDescriptor(proto, "offsetHeight");
      globals.ResizeObserver = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      };
      Object.defineProperty(proto, "offsetHeight", { configurable: true, get: function (this: HTMLElement) { return this.dataset["slot"] === "composer-dock" ? 120 : 0; } });
      try {
        const ui = open(`#/sessions/${id}`, connection);
        await waitFor(() => expect(ui.view.container.querySelector("[data-slot=message-scroller-viewport]")).not.toBeNull());
        const viewport = ui.view.container.querySelector<HTMLElement>("[data-slot=message-scroller-viewport]")!;
        await waitFor(() => expect(viewport.style.paddingBottom).toBe("136px"));
        expect(viewport.style.scrollPaddingBottom).toBe("136px");
      } finally {
        globals.ResizeObserver = previousObserver;
        if (previousHeight !== undefined) {
          Object.defineProperty(proto, "offsetHeight", previousHeight);
        }
      }
    });
  });
}
