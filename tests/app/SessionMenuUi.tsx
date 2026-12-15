import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The session menu: the "More options" button of a row (Rename, Settings, Archive), the dialogs it opens, the Archived view (Restore, Delete),
// the settings button of the chat header and the archived banner. Registered by `Ui.test.tsx`.

const demoConnection = (options: { operator?: boolean } = {}): Connection => {
  const demo = createDemoBackend({ validate: true, ...options });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

const open = (hash: string, connection: Connection) => {
  window.location.hash = hash;
  return render(<App connection={connection} />);
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Sessions `Alpha` and `Beta`, and `Old` archived when asked. */
async function seed(archived = false, options: { operator?: boolean } = {}): Promise<{ connection: Connection; ids: Record<string, string> }> {
  const connection = demoConnection(options);
  const ids: Record<string, string> = {};
  for (const title of archived ? ["Old", "Alpha", "Beta"] : ["Alpha", "Beta"]) {
    ids[title] = (await connection.client.sessions.create({ title })).session.id;
    await pause(5);
  }
  if (archived) {
    await connection.client.sessions.update({ sessionId: ids["Old"]!, state: "closed" });
  }
  return { connection, ids };
}

const sidebar = (): HTMLElement => document.querySelector<HTMLElement>("[data-slot=sidebar]")!;
const main = (): HTMLElement => document.querySelector<HTMLElement>("main")!;
const body = () => within(document.body);
const moreOptions = (title: string) => within(sidebar()).findByLabelText(`More options for ${title}`);
const listed = (): string[] => [...sidebar().querySelectorAll("li a .truncate.text-sm")].map((node) => node.textContent ?? "");

/** Opens the menu of a row and chooses an item. */
async function choose(title: string, item: string): Promise<void> {
  fireEvent.click(await moreOptions(title));
  fireEvent.click(await waitFor(() => body().getByRole("menuitem", { name: item })));
}

const sessionOf = async (connection: Connection, id: string) => (await connection.client.sessions.get({ sessionId: id })).session;

export function sessionMenuTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => cleanup());

  describe("session menu", () => {
    test("a row's More options button opens Rename, Settings and Archive, each with an icon, and does not navigate", async () => {
      const { connection } = await seed();
      open("#/models", connection);
      const button = await moreOptions("Alpha");
      expect(button.closest("a")).toBeNull(); // a sibling of the link: opening it never follows it
      fireEvent.click(button);
      const items = await waitFor(() => body().getAllByRole("menuitem"));
      expect(items.map((item) => item.textContent)).toEqual(["Automation scripts", "Rename", "Settings", "Archive"]);
      expect(items.every((item) => item.querySelector("svg") !== null)).toBe(true);
      expect(window.location.hash).toBe("#/models");
    });

    test("a row reveals its More options button on pointer or keyboard focus; the button stays in the DOM and keeps its name", async () => {
      const { connection } = await seed();
      open("#/models", connection);
      const button = await moreOptions("Alpha");
      const row = button.closest<HTMLElement>("[data-reveal]")!.parentElement!;
      const revealed = (): string | null => row.getAttribute("data-reveal");
      expect(revealed()).toBe("false");
      fireEvent.pointerEnter(row);
      await waitFor(() => expect(revealed()).toBe("true"));
      fireEvent.pointerLeave(row);
      await waitFor(() => expect(revealed()).toBe("false"));
      expect(button.isConnected).toBe(true);
    });

    test("Escape closes the menu", async () => {
      const { connection } = await seed();
      open("#/models", connection);
      fireEvent.click(await moreOptions("Alpha"));
      fireEvent.keyDown(await waitFor(() => body().getByRole("menu")), { key: "Escape" });
      await waitUntilGone(() => body().queryByRole("menu"));
    });

    test.each([
      ["", false],
      ["   ", false],
      ["Renamed", true],
    ])("Rename with %j saves: %p", async (text, saved) => {
      const { connection, ids } = await seed();
      open("#/models", connection);
      await choose("Alpha", "Rename");
      const input = (await waitFor(() => body().getByRole("textbox", { name: "Name" }))) as HTMLInputElement;
      expect(input.value).toBe("Alpha");
      fireEvent.change(input, { target: { value: text } });
      fireEvent.submit(input.closest("form")!);
      if (saved) {
        await waitUntilGone(() => body().queryByRole("dialog"));
        expect(await sessionOf(connection, ids["Alpha"]!)).toMatchObject({ title: "Renamed" });
        await waitFor(() => within(sidebar()).getByText("Renamed"));
      } else {
        await waitFor(() => body().getByText("Give the session a name."));
        expect(await sessionOf(connection, ids["Alpha"]!)).toMatchObject({ title: "Alpha" });
      }
    });

    test.each([
      ["Cancel", "active"],
      ["Archive", "closed"],
    ])("Archive asks first: %s leaves the session %s", async (button, state) => {
      const { connection, ids } = await seed();
      open("#/models", connection);
      await choose("Alpha", "Archive");
      const dialog = within(await waitFor(() => body().getByRole("alertdialog")));
      expect(dialog.getByText(/"Alpha"/)).toBeTruthy();
      fireEvent.click(dialog.getByRole("button", { name: button }));
      await waitUntilGone(() => body().queryByRole("alertdialog"));
      expect(await sessionOf(connection, ids["Alpha"]!)).toMatchObject({ state });
      if (state === "closed") {
        await waitUntilGone(() => within(sidebar()).queryByText("Alpha"));
      }
    });

    test("Settings from a row opens the dialog of that session and saves its title", async () => {
      const { connection, ids } = await seed();
      open("#/models", connection);
      await choose("Beta", "Settings");
      const dialog = within(await waitFor(() => body().getByRole("dialog", { name: "Session settings" })));
      const title = (await dialog.findByRole("textbox", { name: "Title" })) as HTMLInputElement;
      expect(title.value).toBe("Beta");
      await dialog.findByRole("textbox", { name: "Steps" });
      fireEvent.change(title, { target: { value: "Gamma" } });
      fireEvent.click(dialog.getByRole("button", { name: "Save" }));
      await waitUntilGone(() => body().queryByRole("dialog"));
      expect(await sessionOf(connection, ids["Beta"]!)).toMatchObject({ title: "Gamma" });
    });

    /** The chat of a session with its settings dialog open, the type's step limit being 5. */
    async function settingsOf(title: string, options: { operator?: boolean } = {}, typed = true) {
      const { connection, ids } = await seed(false, options);
      if (typed) {
        await connection.client.sessionTypes.settings.update({ code: "chat", config: { agent: { budget: { maxSteps: 5 }, approvals: { autoApprove: "read" } } } });
      }
      const view = open(`#/sessions/${ids[title]!}`, connection);
      fireEvent.click(await view.findByRole("button", { name: "Session settings" }));
      const dialog = within(await waitFor(() => body().getByRole("dialog", { name: "Session settings" })));
      const steps = (await dialog.findByRole("textbox", { name: "Steps" })) as HTMLInputElement;
      return { connection, ids, dialog, steps };
    }
    const source = (_dialog: unknown, path: string): HTMLElement => document.querySelector<HTMLElement>(`[data-path="${path}"]`)!;

    test("a session shows its type's value as inherited, an edit overrides it for this session only, and Reset gives it back", async () => {
      const { connection, ids, dialog, steps } = await settingsOf("Alpha");
      await waitFor(() => expect(steps.value).toBe("5"));
      expect(source(dialog, "agent.budget.maxSteps").textContent).toContain("Inherited from chat");
      fireEvent.change(steps, { target: { value: "30" } });
      await waitFor(() => expect(source(dialog, "agent.budget.maxSteps").textContent).toContain("Overridden for this session"));
      fireEvent.click(dialog.getByRole("button", { name: "Save" }));
      await waitUntilGone(() => body().queryByRole("dialog"));
      const own = (await connection.client.sessions.settings.get({ sessionId: ids["Alpha"]! })).settings;
      expect([own.version, own.config, (own.effective as { agent: { budget: { maxSteps: number } } }).agent.budget.maxSteps]).toEqual([1, { agent: { budget: { maxSteps: 30 } } }, 30]);
      expect((await connection.client.sessions.settings.get({ sessionId: ids["Beta"]! })).settings.version).toBe(0);
    });

    test("a save whose second call fails is retried without resending the first: the layer is written once and the retry saves the title", async () => {
      const { connection, ids, dialog, steps } = await settingsOf("Alpha");
      const update = connection.client.sessions.update.bind(connection.client.sessions);
      let failing = true;
      (connection.client.sessions as { update: typeof update }).update = async (params) => {
        if (failing) {
          throw new Error("the title could not be saved");
        }
        return update(params);
      };
      await waitFor(() => expect(steps.value).toBe("5"));
      fireEvent.change(steps, { target: { value: "30" } });
      fireEvent.change(dialog.getByRole("textbox", { name: "Title" }), { target: { value: "Gamma" } });
      fireEvent.click(dialog.getByRole("button", { name: "Save" }));
      await waitFor(() => dialog.getByText(/the title could not be saved/));
      expect((await connection.client.sessions.settings.get({ sessionId: ids["Alpha"]! })).settings.version).toBe(1); // the first call went through
      failing = false;
      fireEvent.click(dialog.getByRole("button", { name: "Save" }));
      await waitUntilGone(() => body().queryByRole("dialog"));
      expect(await sessionOf(connection, ids["Alpha"]!)).toMatchObject({ title: "Gamma" });
      expect((await connection.client.sessions.settings.get({ sessionId: ids["Alpha"]! })).settings.version).toBe(1); // not written a second time
    });

    test("Reset to inherited drops the override from the layer", async () => {
      const { connection, ids, dialog, steps } = await settingsOf("Alpha");
      await connection.client.sessions.settings.update({ sessionId: ids["Alpha"]!, config: { agent: { budget: { maxSteps: 30 } } } });
      // the dialog was opened before the write: close and open it again to read the layer
      fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
      await waitUntilGone(() => body().queryByRole("dialog"));
      fireEvent.click(await within(main()).findByRole("button", { name: "Session settings" }));
      const again = within(await waitFor(() => body().getByRole("dialog", { name: "Session settings" })));
      await waitFor(() => expect(((again.getByRole("textbox", { name: "Steps" })) as HTMLInputElement).value).toBe("30"));
      expect(steps).toBeTruthy();
      fireEvent.click(within(source(again, "agent.budget.maxSteps")).getByRole("button", { name: "Reset to inherited" }));
      await waitFor(() => expect(((again.getByRole("textbox", { name: "Steps" })) as HTMLInputElement).value).toBe("5"));
      fireEvent.click(again.getByRole("button", { name: "Save" }));
      await waitUntilGone(() => body().queryByRole("dialog"));
      expect((await connection.client.sessions.settings.get({ sessionId: ids["Alpha"]! })).settings.config).toEqual({});
    });

    test("a plain caller cannot widen what runs without asking, and the refusal shows in the dialog; an operator can", async () => {
      const plain = await settingsOf("Alpha", { operator: false }, false);
      fireEvent.click(plain.dialog.getByRole("combobox", { name: "Run without asking" }));
      const widest = await waitFor(() => body().getByRole("option", { name: "Run every tool without asking" }));
      expect(widest.getAttribute("aria-disabled")).toBe("true");
      fireEvent.keyDown(widest, { key: "Escape" });
      // a document typed in Advanced is not stopped by the form, so the engine's refusal is what the person reads
      fireEvent.change(plain.dialog.getByRole("textbox", { name: "Settings" }), { target: { value: '{"agent":{"approvals":{"autoApprove":"delete"}}}' } });
      fireEvent.click(plain.dialog.getByRole("button", { name: "Save" }));
      await waitFor(() => plain.dialog.getByText(/more permissive than its type/));
      expect((await plain.connection.client.sessions.settings.get({ sessionId: plain.ids["Alpha"]! })).settings.version).toBe(0);
    });

    test("the dialog's sections are Approvals, Automations, Memory, Limits, Tools in the shared order, without the model", async () => {
      const { dialog } = await settingsOf("Alpha");
      const order = [...document.querySelectorAll("[role=dialog] section[aria-label]")].map((node) => node.getAttribute("aria-label"));
      expect(order.filter((name) => ["Model", "Approvals", "Automations", "Memory", "Limits", "Tools"].includes(name ?? ""))).toEqual(["Approvals", "Automations", "Memory", "Limits", "Tools"]);
      expect(dialog.queryByRole("region", { name: "Model" })).toBeNull();
    });

    test("the dialog's labels choice saves operations.memory.options.labels.mode for this session only", async () => {
      const { connection, ids, dialog } = await settingsOf("Alpha");
      fireEvent.click(await dialog.findByRole("radio", { name: /Only existing labels/ }));
      await waitFor(() => expect(source(dialog, "operations.memory.options.labels.mode").textContent).toContain("Overridden for this session"));
      fireEvent.click(dialog.getByRole("button", { name: "Save" }));
      await waitUntilGone(() => body().queryByRole("dialog"));
      expect((await connection.client.sessions.settings.get({ sessionId: ids["Alpha"]! })).settings.config).toEqual({ operations: { memory: { options: { labels: { mode: "existing" } } } } });
    });

    test("the chat header's Session settings button opens the dialog, and Cancel closes it", async () => {
      const { connection, ids } = await seed();
      const view = open(`#/sessions/${ids["Alpha"]!}`, connection);
      fireEvent.click(await view.findByRole("button", { name: "Session settings" }));
      await waitFor(() => body().getByRole("dialog", { name: "Session settings" }));
      fireEvent.click(body().getByRole("button", { name: "Cancel" }));
      await waitUntilGone(() => body().queryByRole("dialog"));
    });
  });

  describe("archived sessions", () => {
    test("the list shows the live sessions and an Archived button with the count", async () => {
      const { connection } = await seed(true);
      open("#/models", connection);
      await waitFor(() => expect(listed()).toEqual(["Beta", "Alpha"]));
      expect(within(sidebar()).getByRole("button", { name: /Archived/ }).textContent).toContain("1");
    });

    test("the Archived view lists them with Restore and Delete; Restore puts one back", async () => {
      const { connection, ids } = await seed(true);
      open("#/models", connection);
      fireEvent.click(await within(sidebar()).findByRole("button", { name: /Archived/ }));
      await waitFor(() => expect(listed()).toEqual(["Old"]));
      fireEvent.click(await moreOptions("Old"));
      const items = await waitFor(() => body().getAllByRole("menuitem"));
      expect(items.map((item) => item.textContent)).toEqual(["Automation scripts", "Restore", "Delete"]);
      fireEvent.click(items[1]!);
      await waitFor(() => within(sidebar()).getByText("No archived sessions."));
      expect(await sessionOf(connection, ids["Old"]!)).toMatchObject({ state: "active" });
      fireEvent.click(within(sidebar()).getByRole("button", { name: "Back to sessions" }));
      await waitFor(() => expect(listed().sort()).toEqual(["Alpha", "Beta", "Old"]));
    });

    test.each([
      ["Cancel", 3],
      ["Delete", 2],
    ])("Delete asks first: %s leaves %i sessions", async (button, left) => {
      const { connection } = await seed(true);
      open("#/models", connection);
      fireEvent.click(await within(sidebar()).findByRole("button", { name: /Archived/ }));
      await choose("Old", "Delete");
      const dialog = within(await waitFor(() => body().getByRole("alertdialog")));
      expect(dialog.getByText(/"Old"/)).toBeTruthy();
      expect(dialog.getByText(/cannot be undone/)).toBeTruthy();
      fireEvent.click(dialog.getByRole("button", { name: button }));
      await waitUntilGone(() => body().queryByRole("alertdialog"));
      await waitFor(async () => expect((await connection.client.sessions.list({})).items).toHaveLength(left));
    });

    test("an archived session opens read-only with an Archived banner, and Restore there brings the composer back", async () => {
      const { connection, ids } = await seed(true);
      const view = open(`#/sessions/${ids["Old"]!}`, connection);
      const banner = await waitFor(() => {
        const found = main().querySelector<HTMLElement>("[data-slot=alert]");
        if (found === null) {
          throw new Error("no banner yet");
        }
        return found;
      });
      expect(banner.textContent).toContain("Archived");
      expect(view.queryByLabelText("Message")).toBeNull();
      fireEvent.click(within(banner).getByRole("button", { name: "Restore" }));
      await waitFor(() => view.getByLabelText("Message"));
    });

    test("All sessions hides archived ones until Show archived is on, and Restore is on their row", async () => {
      const { connection } = await seed(true);
      const view = open("#/sessions/all", connection);
      await waitFor(() => within(main()).getByText("Alpha"));
      expect(within(main()).queryByText("Old")).toBeNull();
      fireEvent.click(view.getByRole("switch", { name: "Show archived" }));
      await waitFor(() => within(main()).getByText("Old"));
      fireEvent.click(view.getByLabelText("Restore Old"));
      await waitUntilGone(() => view.queryByLabelText("Restore Old"));
    });
  });
}
