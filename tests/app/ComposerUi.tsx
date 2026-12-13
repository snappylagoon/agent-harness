import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { readBox, writeBox } from "@agent-harness/app/modules/ComposerApi";
import { setNative } from "@agent-harness/app/native/Native";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The composer's controls: Send, Stop and Queue, Enter and Shift+Enter, the Queue button and the "+" menu. Registered by `Ui.test.tsx`.

const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

/** A chat with a turn waiting for approval (so the session is running), or an idle one. `connection` and `message` (what the running turn was asked) are for the queue's tests. */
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
  const box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement);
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
const queueButton = (ui: { form: ReturnType<typeof within> }, count: number) => ui.form.getByRole("button", { name: `Queue (${count})` });

export function composerTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => cleanup());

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
      expect(press(ui.box, { shiftKey: true })).toBe(true); // not prevented
    });

    test("Enter on an empty draft does nothing, running or not", async () => {
      const ui = await chat(true);
      press(ui.box, {});
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect((await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items).toHaveLength(0);
    });

    test("the placeholder follows the state", async () => {
      const idle = await chat(false);
      expect(idle.box.placeholder).toBe("Message the model. Enter to send, Shift+Enter for a new line");
      cleanup();
      const running = await chat(true);
      expect(running.box.placeholder).toBe("Enter to queue behind the running turn");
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
      await waitUntilGone(() => ui.form.queryAllByRole("button").find((button: HTMLElement) => (button.textContent ?? "").startsWith("Queue (")) ?? null, { timeout: 3000 });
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
      // the key hint sits at the right, with the chevron: only the label is stretched
      expect(items[1]!.querySelector("[data-slot=dropdown-menu-shortcut]")!.className).not.toContain("ml-auto");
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
      // the selector sits in the right-hand group with the send button, the chip with the "+" menu on the left
      expect(selector.parentElement === send.parentElement).toBe(true);
      // the token usage meter is in that group too, right before the selector
      const meter = ui.box.closest("form")!.querySelector<HTMLElement>("button[aria-label^=\"Context window\"]");
      if (meter !== null) {
        expect(meter.parentElement === selector.parentElement).toBe(true);
        expect(order(meter, selector)).toBe(true);
      }
      expect(chip.textContent).toContain("agent-harness");
      expect(chip.getAttribute("aria-label")).toContain(String.raw`C:\Demo\Projects\agent-harness`);
      fireEvent.click(chip);
      await waitFor(() => body().getByRole("dialog", { name: "Folders for the model" }));
      expect(window.location.hash).not.toContain("settings");
    });

    test("Add folder opens the Folders modal with its add form, and the chosen folder is given to the file tools", async () => {
      const ui = await chat(false);
      fireEvent.click(within((await openMenu(ui)).menu).getByRole("menuitem", { name: "Add folder…" }));
      const form = await waitFor(() => body().getByRole("dialog", { name: "Add a folder for the model" }));
      expect(window.location.hash).not.toContain("settings");
      expect(body().getAllByRole("dialog")).toHaveLength(1);
      fireEvent.change(await waitFor(() => within(form).getByLabelText("Folder")), { target: { value: String.raw`C:\Demo\Chosen` } });
      fireEvent.click(within(form).getByRole("button", { name: "Add folder" }));
      await waitFor(async () => expect((await ui.client.workspace.folders.list({})).items).toContainEqual(expect.objectContaining({ path: String.raw`C:\Demo\Chosen`, access: "ask", project: expect.objectContaining({ kind: "folder" }) })));
    });

    test("Add folder also makes the folder a project: Coding for a git folder", async () => {
      const ui = await chat(false);
      fireEvent.click(within((await openMenu(ui)).menu).getByRole("menuitem", { name: "Add folder…" }));
      const form = await waitFor(() => body().getByRole("dialog", { name: "Add a folder for the model" }));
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
