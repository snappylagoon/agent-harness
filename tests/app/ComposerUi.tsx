import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { readBox, writeBox } from "@agent-harness/app/modules/ComposerApi";
import { setNative } from "@agent-harness/app/native/Native";
import { AgentError, CLIENT_ERROR_CODES } from "@agent-harness/client-sdk";
import { boxSendStore } from "@agent-harness/app/modules/ComposerApi";
import { SendKind } from "@agent-harness/app/features/chat/SendSteps";
import { navigate } from "@agent-harness/app/router/Router";
import { act } from "react";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";


const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

export async function chat(running: boolean, fileNames: readonly string[] = [], options: { readonly connection?: Connection; readonly message?: string } = {}) {
  const connection = options.connection ?? demoConnection();
  const { client } = connection;
  const { session } = await client.sessions.create({});
  for (const name of fileNames) {
    await client.files.attach({ sessionId: session.id, name }, "lions", { contentType: "text/plain" });
  }
  const turn = running ? (await client.turns.start({ sessionId: session.id, message: options.message ?? "approve it" })).turn! : null;
  window.location.hash = `#/sessions/${session.id}`;
  const view = render(<App connection={connection} />);
  const box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement, { timeout: 5000 });
  const form = box.closest("form")!;
  if (running) {
    await waitFor(() => within(form).getByRole("button", { name: "Stop" }));
  }
  return { client, sessionId: session.id, turn, view, box, form: within(form) };
}

export const type = (box: HTMLElement, text: string) => fireEvent.change(box, { target: { value: text } });
export const press = (box: HTMLElement, init: KeyboardEventInit & { keyCode?: number }) => fireEvent.keyDown(box, { key: "Enter", ...init });
const names = (form: ReturnType<typeof within>): (string | null)[] =>
  form
    .queryAllByRole("button")
    .map((button: HTMLElement) => button.getAttribute("aria-label"))
    .filter((name: string | null) => name === "Send" || name === "Stop" || name === "Queue message");
export const body = () => within(document.body);
const queueButton = (ui: { form: ReturnType<typeof within> }, count: number) => ui.form.getByRole("button", { name: `Queued messages (${count})` });

export const paste = (box: HTMLElement, text: string, files: readonly File[] = []) => {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", { value: { getData: () => text, files, items: files.map((file) => ({ kind: "file", getAsFile: () => file })), types: ["text/plain", "text/html"] } });
  fireEvent(box, event);
  return event;
};

export function composerTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => cleanup());

  describe("adaptive clipboard paste", () => {
    test("committed creation with a lost acknowledgement reuses its project and key after route change", async () => {
      const connection = demoConnection();
      const client = connection.client;
      const first = await client.projects.create({ name: "Captured project" });
      const second = await client.projects.create({ name: "Other project" });
      const realCreate = client.sessions.create.bind(client.sessions);
      const committed = new Map<string, Awaited<ReturnType<typeof realCreate>>>();
      const create = spyOn(client.sessions, "create").mockImplementation(async (params, options) => {
        const key = options?.idempotencyKey;
        if (key === undefined) throw new Error("creation key missing from SDK options");
        const previous = committed.get(key);
        if (previous !== undefined) return previous;
        const result = await realCreate(params, options);
        committed.set(key, result);
        if (committed.size === 1) throw new AgentError({ code: CLIENT_ERROR_CODES.network, message: "committed; acknowledgement lost" });
        return result;
      });
      window.location.hash = `#/projects/${first.id}/new`;
      const view = render(<App connection={connection} />);
      let box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement, { timeout: 5000 });
      type(box, "first attempt");
      fireEvent.click(within(box.closest("form")!).getByRole("button", { name: "Send" }));
      await waitFor(() => expect(boxSendStore("new").current.kind).toBe(SendKind.Uncertain));
      await act(async () => { navigate(`/projects/${second.id}/new`); });
      await waitFor(() => view.getByRole("button", { name: "Project: Other project" }));
      box = view.getByLabelText("Message") as HTMLTextAreaElement;
      fireEvent.click(within(box.closest("form")!).getByRole("button", { name: "Send" }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(boxSendStore("new").current.kind).toBe(SendKind.Idle));
      await waitFor(() => expect(window.location.hash).toContain([...committed.values()][0]!.session.id));
      expect(create.mock.calls.map(([params]) => params?.project)).toEqual([first.id, first.id]);
      expect(create.mock.calls[0]?.[1]?.idempotencyKey).toBe(create.mock.calls[1]?.[1]?.idempotencyKey);
      expect(committed.size).toBe(1);
      await act(async () => { navigate(`/projects/${second.id}/new`); });
      box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement);
      type(box, "intentional next send");
      fireEvent.click(within(box.closest("form")!).getByRole("button", { name: "Send" }));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(3));
      expect(create.mock.calls[2]?.[0]?.project).toBe(second.id);
      expect(create.mock.calls[2]?.[1]?.idempotencyKey).not.toBe(create.mock.calls[0]?.[1]?.idempotencyKey);
      expect(committed.size).toBe(2);
      await waitFor(() => expect(window.location.hash).toContain([...committed.values()][1]!.session.id));
      create.mockRestore();
    });
    test("mixed short text keeps native insertion and stages each image once", async () => {
      const ui = await chat(false);
      type(ui.box, "before after");
      ui.box.setSelectionRange(3, 5);
      const file = new File(["synthetic image"], "fixture.png", { type: "image/png" });
      expect(paste(ui.box, "caption", [file]).defaultPrevented).toBe(false);
      expect(readBox(ui.sessionId).files).toHaveLength(1);
      expect(ui.box.value).toBe("before after");
      expect(ui.box.selectionStart).toBe(3);
      fireEvent.click(ui.form.getByRole("button", { name: "Remove attachment fixture.png" }));
      expect(readBox(ui.sessionId).files).toHaveLength(0);
    });

    test("long paste preserves selection and can be inspected and moved into it", async () => {
      const ui = await chat(false);
      type(ui.box, "prefix suffix");
      ui.box.setSelectionRange(7, 13);
      const text = "😀".repeat(2501);
      expect(paste(ui.box, text).defaultPrevented).toBe(true);
      expect(ui.box.value).toBe("prefix suffix");
      fireEvent.click(ui.form.getByRole("button", { name: "Inspect pasted-text.txt" }));
      const dialog = await waitFor(() => body().getByRole("dialog"));
      expect((within(dialog).getByLabelText("Pasted text preview") as HTMLTextAreaElement).value).toBe(text);
      fireEvent.click(within(dialog).getByRole("button", { name: "Move into message" }));
      await waitFor(() => expect(ui.box.value).toBe(`prefix ${text}`));
      expect(readBox(ui.sessionId).files).toHaveLength(0);
    });

    test.each([false, true])("image-only paste sends its reference with running=%p", async (running) => {
      const ui = await chat(running);
      const start = spyOn(ui.client.turns, "start");
      paste(ui.box, "", [new File(["synthetic image"], "fixture.png", { type: "image/png" })]);
      const button = await waitFor(() => ui.form.getByRole("button", { name: running ? "Queue message" : "Send" }));
      expect((button as HTMLButtonElement).disabled).toBe(false);
      fireEvent.click(button);
      await waitFor(() => expect(start).toHaveBeenCalled());
      expect(start.mock.calls.at(-1)?.[0].message).toMatchObject({ role: "user", content: [{ kind: "file", mediaType: "image/png", source: { kind: "stored_file" } }] });
      start.mockRestore();
    });

    test("landing long-text-only paste sends a structured first message", async () => {
      const connection = demoConnection();
      const start = spyOn(connection.client.turns, "start");
      window.location.hash = "#/sessions";
      const view = render(<App connection={connection} />);
      const box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement);
      paste(box, "x".repeat(2501));
      fireEvent.click(within(box.closest("form")!).getByRole("button", { name: "Send" }));
      await waitFor(() => expect(start).toHaveBeenCalled());
      expect(start.mock.calls.at(-1)?.[0].message).toMatchObject({ role: "user", content: [{ kind: "file", mediaType: "text/plain;charset=utf-8", source: { kind: "stored_file" } }] });
      start.mockRestore();
    });
  });

  describe("the host draft", () => {
    test("the built-in box types into the host's draft of its session and shows what a replacement left there", async () => {
      const ui = await chat(false);
      type(ui.box, "typed here");
      expect(readBox(ui.sessionId).draft).toBe("typed here");
      writeBox(ui.sessionId, { draft: "left by a plugin", files: [] });
      await waitFor(() => expect(ui.box.value).toBe("left by a plugin"));
    });
  });

  describe("composer buttons", () => {
    test.each([
      [false, "", ["Send"], "arrow-up"],
      [false, "hi", ["Send"], "arrow-up"],
      [true, "", ["Stop"], "rect"],
      [true, "hi", ["Queue message", "Stop"], "arrow-up-right"],
    ])("running %p, draft %j shows %j", async (running, text, shown, icon) => {
      const ui = await chat(running);
      if (text !== "") {
        type(ui.box, text);
      }
      await waitFor(() => expect(names(ui.form)).toEqual(shown));
      const first = ui.form.getByRole("button", { name: shown[0]! });
      expect(first.querySelector(icon === "rect" ? "svg rect" : `svg.lucide-${icon}`)).not.toBeNull();
      if (!running) {
        expect((first as HTMLButtonElement).disabled).toBe(text === "");
      }
    });

    test("Stop is red, and it cancels the running turn", async () => {
      const ui = await chat(true);
      const stop = ui.form.getByRole("button", { name: "Stop" });
      expect(stop.className).toContain("bg-destructive");
      fireEvent.click(stop);
      await waitFor(async () => expect((await ui.client.turns.get({ sessionId: ui.sessionId, turnId: ui.turn!.id })).turn.state).toBe("canceled"));
      await waitFor(() => expect(names(ui.form)).toEqual(["Send"]));
    });

    test("the streaming message has its own Stop, the same call", async () => {
      const ui = await chat(true);
      const stops = await waitFor(() => {
        const found = ui.view.getAllByRole("button", { name: "Stop" });
        expect(found).toHaveLength(2);
        return found;
      });
      const onMessage = stops.find((stop) => stop.closest("article") !== null)!;
      expect(onMessage.className).toContain("bg-destructive");
      fireEvent.click(onMessage);
      await waitFor(async () => expect((await ui.client.turns.get({ sessionId: ui.sessionId, turnId: ui.turn!.id })).turn.state).toBe("canceled"));
    });

    test("the landing composer has Send only", async () => {
      window.location.hash = "#/sessions";
      const view = render(<App connection={demoConnection()} />);
      const box = await waitFor(() => view.getByLabelText("Message"));
      type(box, "hello");
      await waitFor(() => expect(names(within(box.closest("form")!))).toEqual(["Send"]));
    });
  });

  describe("composer keys", () => {
    test.each([
      ["Enter", {}],
      ["Ctrl+Enter", { ctrlKey: true }],
      ["Cmd+Enter", { metaKey: true }],
    ])("%s sends when idle", async (_name, init) => {
      const ui = await chat(false);
      type(ui.box, "hello");
      press(ui.box, init);
      await waitFor(() => ui.view.getByText("You said: hello"), { timeout: 3000 });
      expect(ui.box.value).toBe("");
    });

    test("Enter while a turn runs queues the message, and the Queue button counts it", async () => {
      const ui = await chat(true);
      type(ui.box, "later");
      press(ui.box, {});
      await waitFor(() => queueButton(ui, 1));
      expect(ui.box.value).toBe("");
      expect((await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items).toHaveLength(1);
      expect(names(ui.form)).toEqual(["Stop"]);
    });

    const waitingKinds = async (ui: Awaited<ReturnType<typeof chat>>) => (await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items.map((item) => item.kind);

    test.each([
      ["Enter", {}, "message"],
      ["Ctrl+Enter", { ctrlKey: true }, "steer"],
      ["Cmd+Enter", { metaKey: true }, "steer"],
    ] as const)("%s while a turn runs is a %s (queue or steer)", async (_name, init, kind) => {
      const ui = await chat(true);
      type(ui.box, "now");
      press(ui.box, init);
      await waitFor(async () => expect(await waitingKinds(ui)).toEqual([kind]));
      expect(ui.box.value).toBe("");
    });

    test("Ctrl+Enter while composing does not steer", async () => {
      const ui = await chat(true);
      type(ui.box, "draft");
      press(ui.box, { ctrlKey: true, isComposing: true });
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(ui.box.value).toBe("draft");
      expect(await waitingKinds(ui)).toEqual([]);
    });

    test("Ctrl+Enter while editing a queued message saves it and steers it", async () => {
      const ui = await chat(true);
      await ui.client.turns.start({ sessionId: ui.sessionId, message: "queued text" });
      const chip = await waitFor(() => queueButton(ui, 1));
      if (chip.getAttribute("aria-expanded") === "false") fireEvent.click(chip);
      fireEvent.click(await waitFor(() => body().getByRole("button", { name: "Edit message" })));
      await waitFor(() => ui.form.getByRole("button", { name: "Save edit" }));
      type(ui.box, "edited text");
      press(ui.box, { ctrlKey: true });
      await waitUntilGone(() => ui.form.queryByRole("button", { name: "Save edit" }));
      await waitFor(async () => expect(await waitingKinds(ui)).toEqual(["steer"]));
    });

    test("Ctrl+Enter when the turn takes no steer queues the message and says so", async () => {
      const ui = await chat(true, [], { message: "approve it, no steer" });
      type(ui.box, "now");
      press(ui.box, { ctrlKey: true });
      await waitFor(() => body().getByText("The running turn cannot take a message now. Your message is queued."));
      expect(await waitingKinds(ui)).toEqual(["message"]);
    });

    test("the Queue button queues as Enter does", async () => {
      const ui = await chat(true);
      type(ui.box, "later");
      fireEvent.click(await waitFor(() => ui.form.getByRole("button", { name: "Queue message" })));
      await waitFor(() => queueButton(ui, 1));
    });

    test.each([
      ["Shift+Enter", { shiftKey: true }],
      ["Enter while composing", { isComposing: true }],
      ["Enter with keyCode 229", { keyCode: 229 }],
    ])("%s does not send", async (_name, init) => {
      const ui = await chat(false);
      type(ui.box, "draft");
      press(ui.box, init);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(ui.box.value).toBe("draft");
      expect((await ui.client.turns.list({ sessionId: ui.sessionId })).items).toHaveLength(0);
    });

    test("Shift+Enter is left to the textarea (a new line)", async () => {
      const ui = await chat(false);
      type(ui.box, "draft");
      expect(press(ui.box, { shiftKey: true })).toBe(true);
    });

    test("Enter on an empty draft does nothing, running or not", async () => {
      const ui = await chat(true);
      press(ui.box, {});
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect((await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items).toHaveLength(0);
    });

    test("the placeholder follows the state", async () => {
      const idle = await chat(false);
      expect(idle.box.placeholder).toBe("Ask anything, @ to mention, / for actions");
      cleanup();
      const running = await chat(true);
      expect(running.box.placeholder).toBe("Enter to queue, Ctrl+Enter to steer");
    });
  });

  describe("queueing", () => {
    test("a refused queue (queue_full) gives the text back", async () => {
      const ui = await chat(true);
      for (let count = 0; count < 20; count += 1) {
        await ui.client.turns.start({ sessionId: ui.sessionId, message: `m${count}` });
      }
      type(ui.box, "one too many");
      press(ui.box, {});
      await waitFor(() => expect(ui.box.value).toBe("one too many"));
      await waitFor(() => expect(names(ui.form)).toEqual(["Queue message", "Stop"]));
    });

    test("a turn that ends while a draft waits gives Send back, and the draft is not sent", async () => {
      const ui = await chat(true);
      type(ui.box, "not yet");
      await ui.client.turns.cancel({ sessionId: ui.sessionId, turnId: ui.turn!.id });
      await waitFor(() => expect(names(ui.form)).toEqual(["Send"]));
      expect(ui.box.value).toBe("not yet");
      expect((await ui.client.turns.list({ sessionId: ui.sessionId })).items).toHaveLength(1);
    });

    test("the queue empties as the queued messages start and run, in order", async () => {
      const ui = await chat(true);
      await ui.client.turns.start({ sessionId: ui.sessionId, message: "first in line" });
      await ui.client.turns.start({ sessionId: ui.sessionId, message: "second in line" });
      type(ui.box, "third");
      press(ui.box, {});
      await waitFor(() => queueButton(ui, 3));
      fireEvent.click(ui.form.getByRole("button", { name: "Stop" }));
      await waitFor(() => ui.view.getByText("You said: first in line"), { timeout: 3000 });
      await waitUntilGone(() => ui.form.queryAllByRole("button").find((button: HTMLElement) => (button.textContent ?? "").startsWith("Queued messages (")) ?? null, { timeout: 3000 });
      await waitFor(() => ui.view.getByText("You said: third"), { timeout: 3000 });
    });
  });

  describe("the + menu", () => {
    const openMenu = async (ui: { form: ReturnType<typeof within> }) => {
      const trigger = ui.form.getByRole("button", { name: "Add" });
      trigger.focus();
      fireEvent.click(trigger);
      return { trigger, menu: await waitFor(() => body().getByRole("menu")) };
    };
    const openSub = async (menu: HTMLElement, name: string) => {
      fireEvent.click(within(menu).getByRole("menuitem", { name: new RegExp(`^${name}`) }));
      return waitFor(() => body().getAllByRole("menu").at(-1)!);
    };

    test("it lists Attachments, Skills, Commands and, last, Add folder with icons and the key hints", async () => {
      const ui = await chat(false);
      const { menu } = await openMenu(ui);
      const items = within(menu).getAllByRole("menuitem");
      expect(items.map((item) => item.textContent)).toEqual(["Attachments", "Skills$CtrlShiftK", "Commands/", "Add folder…"]);
      expect(items.every((item) => item.querySelector("svg") !== null)).toBe(true);
      expect(within(items[1]!).getAllByText(/^(\$|Ctrl|Shift|K)$/).every((key) => key.tagName === "KBD")).toBe(true);
      expect(items[1]!.querySelector("[data-slot=dropdown-menu-shortcut]")!.className).not.toContain("ml-auto");
    });

    test("the Skills entry has the graduation-cap icon and the Commands entry the square-terminal icon", async () => {
      const ui = await chat(false);
      const items = within((await openMenu(ui)).menu).getAllByRole("menuitem");
      expect(items[1]!.querySelector("svg.lucide-graduation-cap")).not.toBeNull();
      expect(items[2]!.querySelector("svg.lucide-square-terminal")).not.toBeNull();
    });

    test("Attach files opens the picker and the files become chips", async () => {
      const ui = await chat(false);
      const picked = new File(["x"], "picked.txt");
      let calls = 0;
      const restore = setNative({ notify: async () => undefined, openExternal: async () => undefined, openPath: async () => false, pickFiles: async () => ((calls += 1), [picked]) });
      try {
        const { menu } = await openMenu(ui);
        const sub = await openSub(menu, "Attachments");
        fireEvent.click(within(sub).getByRole("menuitem", { name: "Attach files…" }));
        await waitFor(() => within(ui.view.getByLabelText("Files to attach")).getByText("picked.txt"));
        expect(calls).toBe(1);
      } finally {
        restore();
      }
    });

    test("the model selector is at the right, just before the send button, and the folders the model can reach are shown where it was", async () => {
      const ui = await chat(false);
      const selector = await waitFor(() => ui.box.closest("form")!.querySelector<HTMLElement>("button[aria-label='Choose model']")!);
      const chip = await waitFor(() => ui.box.closest("form")!.querySelector<HTMLElement>("[data-slot=folders-chip]")!);
      const send = ui.box.closest("form")!.querySelector<HTMLElement>("button[aria-label=Send]")!;
      const order = (a: Element, b: Element): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
      expect(order(chip, selector)).toBe(true);
      expect(order(selector, send)).toBe(true);
      expect(selector.parentElement === send.parentElement).toBe(true);
      const meter = ui.box.closest("form")!.querySelector<HTMLElement>("button[aria-label^=\"Context window\"]");
      if (meter !== null) {
        expect(meter.parentElement === selector.parentElement).toBe(true);
        expect(order(meter, selector)).toBe(true);
      }
      expect(chip.textContent).toContain("library");
      expect(chip.getAttribute("aria-label")).toContain(String.raw`C:\Demo\Projects\library`);
      fireEvent.click(chip);
      await waitFor(() => body().getByRole("dialog", { name: "Folders for this chat" }));
      expect(window.location.hash).not.toContain("settings");
    });

    test("Add folder opens the Folders modal with its add form, and the chosen folder is given to the file tools", async () => {
      const ui = await chat(false);
      fireEvent.click(within((await openMenu(ui)).menu).getByRole("menuitem", { name: "Add folder…" }));
      const form = await waitFor(() => body().getByRole("dialog", { name: "Add a folder for this chat" }));
      expect(window.location.hash).not.toContain("settings");
      expect(body().getAllByRole("dialog")).toHaveLength(1);
      fireEvent.change(await waitFor(() => within(form).getByLabelText("Folder")), { target: { value: String.raw`C:\Demo\Chosen` } });
      fireEvent.click(within(form).getByRole("button", { name: "Add folder" }));
      await waitFor(async () => expect((await ui.client.workspace.folders.list({})).items).toContainEqual(expect.objectContaining({ path: String.raw`C:\Demo\Chosen`, access: "ask" })));
    });

    test("Add folder also makes the folder a project: Coding for a git folder", async () => {
      const ui = await chat(false);
      fireEvent.click(within((await openMenu(ui)).menu).getByRole("menuitem", { name: "Add folder…" }));
      const form = await waitFor(() => body().getByRole("dialog", { name: "Add a folder for this chat" }));
      expect(within(form).queryByLabelText("Also keep it as a project")).toBeNull();
      fireEvent.change(await waitFor(() => within(form).getByLabelText("Folder")), { target: { value: String.raw`C:\Demo\kept-repo` } });
      fireEvent.click(within(form).getByRole("button", { name: "Add folder" }));
      await waitFor(async () => expect((await ui.client.projects.list({})).items.map((project) => [project.name, project.kind])).toEqual([["kept-repo", "coding"]]));
    });

    test("View attachments shows the count and opens the header's dialog", async () => {
      const ui = await chat(false, ["zoo.txt"]);
      await waitFor(() => ui.view.getByRole("button", { name: "Attachments, 1" }));
      const { menu } = await openMenu(ui);
      const sub = await openSub(menu, "Attachments");
      fireEvent.click(within(sub).getByRole("menuitem", { name: "View attachments (1)" }));
      await waitFor(() => body().getByRole("dialog", { name: "Attachments" }));
    });

    test("Escape closes the menu and the focus goes back to the trigger", async () => {
      const ui = await chat(false);
      const { trigger, menu } = await openMenu(ui);
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitUntilGone(() => body().queryByRole("menu"));
      expect(document.activeElement).toBe(trigger);
    });

    test("the landing's menu has no View attachments", async () => {
      window.location.hash = "#/sessions";
      const view = render(<App connection={demoConnection()} />);
      const box = await waitFor(() => view.getByLabelText("Message"));
      const { menu } = await openMenu({ form: within(box.closest("form")!) });
      const sub = await openSub(menu, "Attachments");
      expect(within(sub).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Attach files…"]);
    });
  });
}
