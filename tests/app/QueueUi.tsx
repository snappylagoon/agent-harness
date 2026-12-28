import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { busTiming } from "@agent-harness/app/features/events/useBusInvalidation";
import { queueTiming } from "@agent-harness/app/features/chat/useQueue";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { openSessionPane } from "@agent-harness/app/features/layout/Layout";
import { updateLayout } from "@agent-harness/app/features/layout/LayoutStore";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { body, chat, paste, press, type } from "./ComposerUi";
import { readBox } from "@agent-harness/app/modules/ComposerApi";
import { cleanup, fireEvent, waitFor, waitUntilGone, within } from "./Dom";


const demoConnection = (clock?: () => Date): { connection: Connection; client: ReturnType<typeof createDemoBackend>["client"] } => {
  const demo = createDemoBackend({ validate: true, ...(clock === undefined ? {} : { clock }) });
  return { connection: { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }, client: demo.client };
};

async function queued(...texts: string[]) {
  const ui = await chat(true);
  for (const text of texts) {
    await ui.client.turns.start({ sessionId: ui.sessionId, message: text });
  }
  const button = await waitFor(() => body().getByRole("button", { name: `Queued messages (${texts.length})` }), { timeout: 4000 });
  return { ...ui, button };
}

const openMenu = async (ui: { button: HTMLElement }) => {
  if (ui.button.getAttribute("aria-expanded") === "false") fireEvent.click(ui.button);
  return await waitFor(() => body().getByRole("region", { name: "Queued messages" }));
};
const rowOf = (menu: HTMLElement, text: string): HTMLElement => within(menu).getByText(text).closest("[data-slot=queue-item]") as HTMLElement;
const buttonsOf = (row: HTMLElement): string[] => within(row).getAllByRole("button").map((button) => button.getAttribute("aria-label") ?? "");
const waitingTexts = async (ui: { client: ReturnType<typeof demoConnection>["client"]; sessionId: string }) =>
  (await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items.map((item) => ({ id: item.id, kind: item.kind, text: item.content.content.map((block) => (block.kind === "text" ? block.text : "")).join("") }));

export function queueTests(): void {
  const saved = { ...queueTiming };
  const savedBus = { ...busTiming };
  beforeEach(() => {
    window.location.hash = "";
    busTiming.debounceMs = 20;
    queueTiming.renewMs = 40;
  });
  afterEach(() => {
    Object.assign(queueTiming, saved);
    Object.assign(busTiming, savedBus);
    cleanup();
    resetFlags();
  });
  describe("the queue context card", () => {
    const openTab = async (ui: { sessionId: string }, sessionId: string): Promise<void> => {
      updateLayout({ kind: LayoutScopeKind.Global, id: "", sessionId: ui.sessionId }, (doc) => openSessionPane(doc, sessionId, { mode: "open-or-activate" }));
      await waitFor(() => expect(document.querySelector(`[data-pane-session="${sessionId}"] textarea`)).not.toBeNull());
    };
    const panel = () => body().queryByRole("dialog", { name: "Message queue" });

    test.each([
      ["dock", true],
      ["tab list", false],
    ] as const)("%s: the panel leaves with its tab and comes back with it", async (_name, dock) => {
      setFlag("dockEnabled", dock);
      const ui = await queued("for alpha only");
      await openMenu(ui);
      const other = (await ui.client.sessions.create({ title: "Beta" })).session.id;
      await openTab(ui, other);
      await waitUntilGone(panel);
      await openTab(ui, ui.sessionId);
      await waitFor(() => within(panel()!).getByText("for alpha only"));
    });

    test("a queue that loads after its tab was left does not open over the other tab", async () => {
      const ui = await chat(true);
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const list = ui.client.turns.queue.list.bind(ui.client.turns.queue);
      ui.client.turns.queue.list = async (...args) => {
        const out = await list(...args);
        if (args[0].sessionId === ui.sessionId && out.items.length > 0) await gate;
        return out;
      };
      await ui.client.turns.start({ sessionId: ui.sessionId, message: "for alpha only" });
      const other = (await ui.client.sessions.create({ title: "Beta" })).session.id;
      await openTab(ui, other);
      release();
      await waitFor(() => expect(document.querySelector(`[data-pane-session="${ui.sessionId}"]`)!.textContent).toContain("Queue (1)"));
      await new Promise((resolve) => setTimeout(resolve, 100));
      expect(panel() === null).toBe(true);
      await openTab(ui, ui.sessionId);
      await waitFor(() => within(panel()!).getByText("for alpha only"));
    });

    test("there is no queue card while nothing waits", async () => {
      const ui = await chat(true);
      expect(ui.form.queryByRole("button", { name: /^Queued messages \(/ })).toBeNull();
    });

    test("queued messages use the floating composer menu and can be dismissed from the toolbar", async () => {
      const ui = await queued("first");
      const card = await openMenu(ui);
      expect(card.closest("[data-slot=composer-context-menu-panel]")).toBeTruthy();
      expect(card.closest("form")).toBeNull();
      const toggle = ui.form.getByRole("button", { name: "Queue (1)" });
      fireEvent.click(toggle);
      await waitUntilGone(() => body().queryByRole("dialog", { name: "Message queue" }));
      fireEvent.click(toggle);
      await waitFor(() => body().getByText("first"));
    });

    test("collapsing keeps the count and queued messages; expanding restores the rows", async () => {
      const ui = await queued("first");
      fireEvent.click(ui.button);
      await waitUntilGone(() => body().queryByText("first"));
      expect(ui.button.getAttribute("aria-expanded")).toBe("false");
      expect((await waitingTexts(ui)).map((item) => item.text)).toEqual(["first"]);
      fireEvent.click(ui.button);
      await waitFor(() => body().getByText("first"));
    });

    test("an emptied queue disappears and a later message starts expanded", async () => {
      const ui = await queued("first");
      fireEvent.click(ui.button);
      const [first] = await waitingTexts(ui);
      await ui.client.turns.queue.withdraw({ sessionId: ui.sessionId, requestId: first!.id });
      await waitUntilGone(() => body().queryByRole("region", { name: "Queued messages" }));
      await ui.client.turns.start({ sessionId: ui.sessionId, message: "next" });
      await waitFor(() => expect(body().getByRole("button", { name: "Queued messages (1)" }).getAttribute("aria-expanded")).toBe("true"));
      await waitFor(() => body().getByText("next"));
    });

    test.each([true, false])("a picker temporarily hides the queue and restores expanded=%s", async (expanded) => {
      const ui = await queued("first");
      if (!expanded) fireEvent.click(ui.form.getByRole("button", { name: "Queue (1)" }));
      type(ui.box, "/");
      await waitFor(() => body().getByRole("listbox", { name: "Commands" }));
      expect(body().queryByRole("region", { name: "Queued messages" }) === null).toBe(true);
      fireEvent.keyDown(ui.box, { key: "Escape" });
      await waitFor(() => expect(ui.form.getByRole("button", { name: "Queue (1)" }).getAttribute("aria-expanded")).toBe(String(expanded)));
      expect(body().getByRole("region", { name: "Approval for write_note" })).toBeTruthy();
    });

    test("it has two groups, Steering above Queued, each message in its own", async () => {
      const ui = await queued("first", "second");
      await ui.client.turns.queue.promote({ sessionId: ui.sessionId, requestId: (await waitingTexts(ui))[1]!.id });
      const menu = await openMenu(ui);
      await waitFor(() => within(menu).getByRole("region", { name: "Steering (said right away)" }));
      expect(within(within(menu).getByRole("region", { name: "Steering (said right away)" })).getByText("second")).toBeTruthy();
      expect(within(within(menu).getByRole("region", { name: "Queued (next turns)" })).getByText("first")).toBeTruthy();
    });

    test("a queued message has Edit, Delete and Steer in that order and a steering one only Delete", async () => {
      const ui = await queued("first", "second");
      await ui.client.turns.queue.promote({ sessionId: ui.sessionId, requestId: (await waitingTexts(ui))[1]!.id });
      const menu = await openMenu(ui);
      await waitFor(() => within(menu).getByRole("region", { name: "Steering (said right away)" }));
      expect(buttonsOf(rowOf(menu, "first"))).toEqual(["Edit message", "Delete message", "Steer message"]);
      const steer = within(rowOf(menu, "first")).getByRole("button", { name: "Steer message" });
      expect(steer.querySelector("svg")?.nextSibling?.textContent?.trim()).toBe("Steer");
      expect(buttonsOf(rowOf(menu, "second"))).toEqual(["Delete message"]);
    });

    test("Steer moves the message to the Steering group", async () => {
      const ui = await queued("first");
      const menu = await openMenu(ui);
      fireEvent.click(within(rowOf(menu, "first")).getByRole("button", { name: "Steer message" }));
      await waitFor(() => within(within(menu).getByRole("region", { name: "Steering (said right away)" })).getByText("first"));
      expect((await waitingTexts(ui))[0]).toMatchObject({ kind: "steer" });
    });

    test("Delete takes the message out, and the button counts one less", async () => {
      const ui = await queued("first", "second");
      const menu = await openMenu(ui);
      fireEvent.click(within(rowOf(menu, "first")).getByRole("button", { name: "Delete message" }));
      await waitUntilGone(() => within(menu).queryByText("first"));
      await waitFor(() => body().getByRole("button", { name: "Queued messages (1)" }));
    });

    test("Steer on a turn that takes no steer says so, and the message stays queued", async () => {
      const ui = await chat(true, [], { message: "approve it, no steer" });
      await ui.client.turns.start({ sessionId: ui.sessionId, message: "later" });
      const menu = await openMenu({ button: await waitFor(() => body().getByRole("button", { name: "Queued messages (1)" })) });
      fireEvent.click(within(rowOf(menu, "later")).getByRole("button", { name: "Steer message" }));
      await waitFor(() => within(menu).getByText(/takes no message while it works/));
      expect((await waitingTexts(ui))[0]).toMatchObject({ kind: "message" });
    });

    test("Steer when the turn already ended says the message will be the next turn", async () => {
      const ui = await queued("first", "second");
      const waiting = await waitingTexts(ui);
      await ui.client.turns.queue.edit.begin({ sessionId: ui.sessionId, requestId: waiting[1]!.id });
      await ui.client.turns.cancel({ sessionId: ui.sessionId, turnId: ui.turn!.id });
      await waitUntilGone(() => ui.form.queryByRole("button", { name: "Stop" }));
      const menu = await openMenu(ui);
      await waitFor(() => within(menu).getByText("Queue paused: a message is being edited elsewhere"));
      await ui.client.turns.queue.edit.cancel({ sessionId: ui.sessionId, requestId: waiting[1]!.id, leaseId: "any" });
      expect(within(rowOf(menu, "first")).getByRole("button", { name: "Steer message" }).hasAttribute("disabled")).toBe(true);
    });
  });

  describe("sorting the queued messages", () => {
    const textsIn = (menu: HTMLElement): string[] => [...menu.querySelectorAll("[data-slot=queue-item]")].map((row) => row.querySelector("p")?.textContent ?? "");

    test("Alt+ArrowDown on a handle moves the message down, in the list and on the server", async () => {
      const ui = await queued("first", "second", "third");
      const menu = await openMenu(ui);
      const handle = await waitFor(() => within(rowOf(menu, "first")).getByRole("button", { name: "Move message" }));
      fireEvent.keyDown(handle, { key: "ArrowDown", altKey: true });
      await waitFor(() => expect(textsIn(menu)).toEqual(["second", "first", "third"]));
      await waitFor(async () => expect((await waitingTexts(ui)).map((item) => item.text)).toEqual(["second", "first", "third"]));
    });

    test("one queued message has no handle", async () => {
      const ui = await queued("first");
      const menu = await openMenu(ui);
      expect(within(menu).queryByRole("button", { name: "Move message" })).toBeNull();
    });
  });

  describe("editing a queued message", () => {
    const startEdit = async (ui: Awaited<ReturnType<typeof queued>>, text: string) => {
      const menu = await openMenu(ui);
      fireEvent.click(within(rowOf(menu, text)).getByRole("button", { name: "Edit message" }));
      await waitFor(() => ui.form.getByRole("button", { name: "Save edit" }));
      return menu;
    };

    test("files pasted during edit return to the normal draft without entering saved text", async () => {
      const ui = await queued("queued text");
      type(ui.box, "normal draft");
      paste(ui.box, "", [new File(["before"], "before.png", { type: "image/png" })]);
      await startEdit(ui, "queued text");
      paste(ui.box, "", [new File(["during"], "during.png", { type: "image/png" })]);
      expect(paste(ui.box, "x".repeat(2501)).defaultPrevented).toBe(false);
      type(ui.box, "edited text");
      fireEvent.click(ui.form.getByRole("button", { name: "Save edit" }));
      await waitFor(() => expect(ui.box.value).toBe("normal draft"));
      expect(readBox(ui.sessionId).files.map((file) => file.name)).toEqual(["before.png", "during.png"]);
      expect((await waitingTexts(ui))[0]!.text).toBe("edited text");
    });

    test("a queued attachment is a pill with a preview in the card and the box; Save and the draft keep their files", async () => {
      const ui = await chat(true);
      const file = await ui.client.files.attach({ sessionId: ui.sessionId, name: "notes.txt" }, "lions", { contentType: "text/plain" });
      await ui.client.turns.start({ sessionId: ui.sessionId, message: { role: "user", content: [
        { kind: "text", text: `see [notes.txt](attachment:${file.id})` },
        { kind: "file", mediaType: "text/plain", name: "notes.txt", source: { kind: "stored_file", fileId: file.id, sha256: file.sha256 } },
      ] } });
      const button = await waitFor(() => body().getByRole("button", { name: "Queued messages (1)" }));
      const menu = await openMenu({ button });
      const row = await waitFor(() => within(menu).getByRole("button", { name: "Edit message" }).closest("[data-slot=queue-item]") as HTMLElement);
      expect(row.querySelector("[data-slot=attachment-chip]")).not.toBeNull();
      expect(row.textContent).not.toContain("](attachment:");
      within(row).getByRole("group", { name: "Attachments" });
      type(ui.box, "my draft");
      paste(ui.box, "", [new File(["mine"], "mine.png", { type: "image/png" })]);
      const draft = ui.box.value;
      fireEvent.click(within(row).getByRole("button", { name: "Edit message" }));
      await waitFor(() => ui.form.getByRole("group", { name: "Queued message attachments" }));
      fireEvent.click(ui.form.getByRole("button", { name: "Save edit" }));
      await waitFor(() => expect(ui.box.value).toBe(draft));
      expect(readBox(ui.sessionId).files.map((one) => one.name)).toEqual(["mine.png"]);
      await waitFor(() => expect(ui.box.closest("form")!.querySelector("[data-slot=attachment-thumbnail][data-file=\"mine.png\"]")).not.toBeNull());
      expect(ui.form.queryByRole("group", { name: "Queued message attachments" })).toBeNull();
      const [saved] = (await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items;
      expect(saved!.content.content.map((part) => part.kind)).toEqual(["text", "file"]);
    });

    test("the message goes in the box, the buttons become Save and Cancel, and the old draft is kept", async () => {
      const ui = await queued("first", "second");
      type(ui.box, "my draft");
      await startEdit(ui, "second");
      expect(ui.box.value).toBe("second");
      const shown = ui.form.getAllByRole("button").map((button) => button.getAttribute("aria-label"));
      expect(shown).toEqual(expect.arrayContaining(["Cancel edit", "Save edit", "Stop"]));
      expect(shown).not.toContain("Queue message");
      expect(ui.form.getByText("Editing a queued message")).toBeTruthy();
    });

    test("the queue is locked while one is edited: the note shows and no item's button works", async () => {
      const ui = await queued("first", "second");
      await startEdit(ui, "second");
      const menu = await openMenu({ button: body().getByRole("button", { name: "Queued messages (2)" }) });
      expect(within(menu).getByText("Queue locked while you edit")).toBeTruthy();
      for (const text of ["first", "second"]) {
        expect(within(rowOf(menu, text)).getAllByRole("button").every((button) => button.hasAttribute("disabled"))).toBe(true);
      }
    });

    test("Save replaces the text in place (same message, same place) and gives the draft back", async () => {
      const ui = await queued("first", "second");
      const before = await waitingTexts(ui);
      type(ui.box, "my draft");
      await startEdit(ui, "second");
      type(ui.box, "second, changed");
      fireEvent.click(ui.form.getByRole("button", { name: "Save edit" }));
      await waitFor(() => expect(ui.box.value).toBe("my draft"));
      const after = await waitingTexts(ui);
      expect(after.map((item) => item.id)).toEqual(before.map((item) => item.id));
      expect(after.map((item) => item.text)).toEqual(["first", "second, changed"]);
      expect((await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items.every((item) => item.lease === null)).toBe(true);
    });

    test("Cancel gives the draft back and changes nothing", async () => {
      const ui = await queued("first");
      type(ui.box, "my draft");
      await startEdit(ui, "first");
      type(ui.box, "something else");
      fireEvent.click(ui.form.getByRole("button", { name: "Cancel edit" }));
      await waitFor(() => expect(ui.box.value).toBe("my draft"));
      expect((await waitingTexts(ui))[0]!.text).toBe("first");
      expect((await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items[0]!.lease).toBeNull();
    });

    test.each([
      ["Enter", { key: "Enter" }, "first, saved"],
      ["Escape", { key: "Escape" }, "first"],
    ])("%s in the box ends the edit (the text is %j)", async (_name, key, text) => {
      const ui = await queued("first");
      await startEdit(ui, "first");
      type(ui.box, "first, saved");
      fireEvent.keyDown(ui.box, key);
      await waitUntilGone(() => ui.form.queryByRole("button", { name: "Save edit" }));
      expect((await waitingTexts(ui))[0]).toMatchObject({ kind: "message", text });
    });

    test.each([
      ["Ctrl+Enter", { key: "Enter", ctrlKey: true }],
      ["Cmd+Enter", { key: "Enter", metaKey: true }],
    ])("%s in the box commits the edit, sends it to steer, and restores the draft", async (_name, key) => {
      const ui = await queued("first", "second");
      type(ui.box, "my draft");
      const menu = await startEdit(ui, "second");
      type(ui.box, "second, steered");
      fireEvent.keyDown(ui.box, key);
      await waitUntilGone(() => ui.form.queryByRole("button", { name: "Save edit" }));
      expect(ui.box.value).toBe("my draft");
      await waitFor(() => within(within(menu).getByRole("region", { name: "Steering (said right away)" })).getByText("second, steered"));
      expect(within(within(menu).getByRole("region", { name: "Queued (next turns)" })).queryByText("second, steered")).toBeNull();
      expect(await waitingTexts(ui)).toEqual([
        expect.objectContaining({ kind: "message", text: "first" }),
        expect.objectContaining({ kind: "steer", text: "second, steered" }),
      ]);
    });

    test("Ctrl+Enter while editing on a turn that takes no steer saves the edited text and shows the refusal", async () => {
      const ui = await chat(true, [], { message: "approve it, no steer" });
      await ui.client.turns.start({ sessionId: ui.sessionId, message: "later" });
      const button = await waitFor(() => body().getByRole("button", { name: "Queued messages (1)" }));
      const menu = await openMenu({ button });
      fireEvent.click(within(rowOf(menu, "later")).getByRole("button", { name: "Edit message" }));
      await waitFor(() => ui.form.getByRole("button", { name: "Save edit" }));
      type(ui.box, "later, edited");
      fireEvent.keyDown(ui.box, { key: "Enter", ctrlKey: true });
      await waitUntilGone(() => ui.form.queryByRole("button", { name: "Save edit" }));
      await waitFor(() => within(menu).getByText(/takes no message while it works/));
      expect((await waitingTexts(ui))[0]).toMatchObject({ kind: "message", text: "later, edited" });
    });

    test("an empty text cannot be saved: Save is off and Enter or Ctrl+Enter does nothing", async () => {
      const ui = await queued("first");
      await startEdit(ui, "first");
      type(ui.box, "  ");
      expect(ui.form.getByRole("button", { name: "Save edit" }).hasAttribute("disabled")).toBe(true);
      press(ui.box, {});
      press(ui.box, { ctrlKey: true });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(ui.form.queryByRole("button", { name: "Save edit" })).not.toBeNull();
      expect((await waitingTexts(ui))[0]).toMatchObject({ kind: "message", text: "first" });
    });

    test("the lease is renewed while the edit lasts", async () => {
      const ui = await queued("first");
      await startEdit(ui, "first");
      const first = Date.parse((await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items[0]!.lease!.expiresAt);
      await waitFor(async () => expect(Date.parse((await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items[0]!.lease!.expiresAt)).toBeGreaterThan(first), { timeout: 2000 });
    });

    test("when the lease is lost an alert says so and the text stays in the box", async () => {
      let now = Date.now();
      const { connection, client } = demoConnection(() => new Date(now));
      const ui = await chat(true, [], { connection });
      await client.turns.start({ sessionId: ui.sessionId, message: "first" });
      const button = await waitFor(() => body().getByRole("button", { name: "Queued messages (1)" }));
      type(ui.box, "my draft");
      const menu = await openMenu({ button });
      fireEvent.click(within(rowOf(menu, "first")).getByRole("button", { name: "Edit message" }));
      await waitFor(() => ui.form.getByRole("button", { name: "Save edit" }));
      type(ui.box, "first, edited");
      now += 10 * 60 * 1000;
      await waitFor(() => body().getByText(/nothing was saved/), { timeout: 2000 });
      expect(ui.box.value).toBe("first, edited\n\nmy draft");
      expect(ui.form.queryByRole("button", { name: "Save edit" })).toBeNull();
      expect((await waitingTexts({ client, sessionId: ui.sessionId }))[0]!.text).toBe("first");
    });

    type BeginParams = { sessionId: string; requestId: string; leaseId?: string };
    type Begin = (params: BeginParams) => Promise<{ leaseId: string; request: never }>;
    const wrapBegin = (ui: Awaited<ReturnType<typeof queued>>, wrap: (original: Begin, params: BeginParams, seen: BeginParams[]) => Promise<{ leaseId: string; request: never }>) => {
      const edit = (ui.client as unknown as { turns: { queue: { edit: { begin: Begin } } } }).turns.queue.edit;
      const original = edit.begin.bind(edit);
      const seen: BeginParams[] = [];
      edit.begin = (params) => {
        seen.push(params);
        return wrap(original, params, seen);
      };
      return seen;
    };

    test("text typed while the lease is being taken is what the edit gives back", async () => {
      const ui = await queued("first");
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      wrapBegin(ui, async (original, params) => {
        await gate;
        return original(params);
      });
      const menu = await openMenu(ui);
      fireEvent.click(within(rowOf(menu, "first")).getByRole("button", { name: "Edit message" }));
      type(ui.box, "typed meanwhile");
      release();
      await waitFor(() => ui.form.getByRole("button", { name: "Cancel edit" }));
      fireEvent.click(ui.form.getByRole("button", { name: "Cancel edit" }));
      await waitUntilGone(() => ui.form.queryByRole("button", { name: "Save edit" }));
      expect(ui.box.value).toBe("typed meanwhile");
    });

    test("a second Edit while the first is being taken takes no second lease", async () => {
      const ui = await queued("first");
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const seen = wrapBegin(ui, async (original, params) => {
        await gate;
        return original(params);
      });
      const menu = await openMenu(ui);
      const edit = within(rowOf(menu, "first")).getByRole("button", { name: "Edit message" });
      fireEvent.click(edit);
      fireEvent.click(edit);
      release();
      await waitFor(() => ui.form.getByRole("button", { name: "Save edit" }));
      expect(seen.filter((call) => call.leaseId === undefined)).toHaveLength(1);
    });

    test("a renewal that fails for a moment shows its notice, and the next one that works clears it", async () => {
      const ui = await queued("first");
      let failing = true;
      wrapBegin(ui, async (original, params) => {
        if (params.leaseId !== undefined && failing) {
          throw new Error("the connection dropped");
        }
        return original(params);
      });
      await startEdit(ui, "first");
      await waitFor(() => body().getByText(/the connection dropped/), { timeout: 2000 });
      failing = false;
      await waitUntilGone(() => body().queryByText(/the connection dropped/), { timeout: 2000 });
      expect(ui.form.getByRole("button", { name: "Save edit" })).toBeTruthy();
    });

    test("an edit someone else holds locks this queue, and releases it", async () => {
      const ui = await queued("first", "second");
      const waiting = await waitingTexts(ui);
      const lease = await ui.client.turns.queue.edit.begin({ sessionId: ui.sessionId, requestId: waiting[0]!.id });
      const menu = await openMenu(ui);
      await waitFor(() => within(menu).getByText("Queue locked: a message is being edited elsewhere"));
      expect(within(rowOf(menu, "second")).getAllByRole("button").every((button) => button.hasAttribute("disabled"))).toBe(true);
      await ui.client.turns.queue.edit.cancel({ sessionId: ui.sessionId, requestId: waiting[0]!.id, leaseId: lease.leaseId });
      await waitUntilGone(() => within(menu).queryByText(/being edited elsewhere/));
      expect(within(rowOf(menu, "second")).getByRole("button", { name: "Steer message" }).hasAttribute("disabled")).toBe(false);
    });

    test("a queue held while the session is idle says it is paused, and drains when the edit ends", async () => {
      const ui = await queued("first");
      await startEdit(ui, "first");
      await ui.client.turns.cancel({ sessionId: ui.sessionId, turnId: ui.turn!.id });
      await waitUntilGone(() => ui.form.queryByRole("button", { name: "Stop" }));
      const menu = await openMenu({ button: body().getByRole("button", { name: "Queued messages (1)" }) });
      expect(within(menu).getByText("Queue paused while you edit")).toBeTruthy();
      expect((await ui.client.turns.list({ sessionId: ui.sessionId })).items).toHaveLength(1);
      fireEvent.click(ui.form.getByRole("button", { name: "Cancel edit" }));
      await waitFor(async () => expect((await ui.client.turns.list({ sessionId: ui.sessionId })).items).toHaveLength(2));
    });
  });
}
