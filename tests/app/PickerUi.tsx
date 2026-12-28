import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { dismissToasts } from "@agent-harness/app/lib/Toast";

import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { AgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { ConfirmKind, useRunCommand } from "@agent-harness/app/features/chat/useRunCommand";
import type { Confirm } from "@agent-harness/app/features/chat/useRunCommand";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";
import { body, chat, type } from "./ComposerUi";


type Ui = Awaited<ReturnType<typeof chat>>;

const key = (box: HTMLElement, name: string, init: KeyboardEventInit = {}) => fireEvent.keyDown(box, { key: name, ...init });
const picker = (label: "Commands" | "Skills") => body().getByRole("listbox", { name: label });
const optionNames = (list: HTMLElement) => within(list).getAllByRole("option").map((option) => option.querySelector("span.font-mono")?.textContent ?? "");
const commandNames = (list: HTMLElement) => optionNames(list).filter((name) => name.startsWith("/"));
const openPicker = async (ui: Ui, text: string, label: "Commands" | "Skills" = "Commands") => {
  type(ui.box, text);
  return waitFor(() => within(picker(label)).getAllByRole("option"), { timeout: 3000 }).then(() => picker(label));
};
const flush = () => new Promise((resolve) => setTimeout(resolve, 60));
const turnsOf = async (ui: Ui) => (await ui.client.turns.list({ sessionId: ui.sessionId })).items;

export function pickerTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => {
    cleanup();
    dismissToasts();
  });

  describe("the / picker", () => {
    test("a slash at the start opens the commands, and typing filters them by name", async () => {
      const ui = await chat(false);
      const all = commandNames(await openPicker(ui, "/"));
      expect(all.length).toBeGreaterThan(20);
      type(ui.box, "/arch");
      await waitFor(() => expect(commandNames(picker("Commands"))).toEqual(["/archive", "/restore"]));
    });

    test("the description and the namespace are searched across prompts and commands", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/");
      type(ui.box, "/changed");
      await waitFor(() => expect(optionNames(picker("Commands"))).toEqual(["!git:status"]));
    });

    test("the number of results is announced", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/arch");
      await waitFor(() => within(body().getByRole("listbox", { name: "Commands" }).closest("[cmdk-root]") as HTMLElement).getByText("2 commands"));
    });

    test("the box names the highlighted row (aria-activedescendant)", async () => {
      const ui = await chat(false);
      const list = await openPicker(ui, "/");
      await waitFor(() => {
        const selected = list.querySelector("[aria-selected=true]");
        expect(selected?.id).toBeTruthy();
        expect(ui.box.getAttribute("aria-activedescendant")).toBe(selected!.id);
      });
      expect(ui.box.getAttribute("role")).toBe("combobox");
    });

    test("Enter runs a command that needs no arguments: an action says what it did", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/pwd");
      key(ui.box, "Enter");
      await waitFor(() => body().getByText(new RegExp(`Agent Harness/${ui.sessionId}`)));
      expect(ui.box.value).toBe("");
      await waitUntilGone(() => body().queryByRole("listbox"));
    });

    test("Enter on a command that needs arguments inserts its name and closes", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/label");
      key(ui.box, "Enter");
      await waitFor(() => expect(ui.box.value).toBe("/label "));
      await waitUntilGone(() => body().queryByRole("listbox"));
      expect(await turnsOf(ui)).toHaveLength(0);
    });

    test("Tab inserts the name even when the command needs nothing", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/pwd");
      key(ui.box, "Tab");
      await waitFor(() => expect(ui.box.value).toBe("/pwd "));
    });

    test("the arrows move over the rows, skipping what cannot be chosen", async () => {
      const ui = await chat(false);
      const list = await openPicker(ui, "/tria");
      const rows = within(list).getAllByRole("option");
      expect(rows.map((row) => row.getAttribute("aria-disabled"))).toEqual(["true"]);
      key(ui.box, "ArrowDown");
      expect(list.querySelector("[aria-selected=true]")).toBeNull();
    });

    test.each([
      ["/pw", "Commands"],
      ["$pd", "Skills"],
    ] as const)("Escape closes %j without touching the text, and typing on does not reopen it", async (text, label) => {
      const ui = await chat(false);
      await openPicker(ui, text, label);
      key(ui.box, "Escape");
      await waitUntilGone(() => body().queryByRole("listbox"));
      expect(ui.box.value).toBe(text);
      type(ui.box, `${text}x`);
      await flush();
      expect(body().queryByRole("listbox")).toBeNull();
    });

    test("a row that is off is greyed with its reason, and cannot be chosen; a working-folder row is marked untrusted", async () => {
      const ui = await chat(false);
      const list = await openPicker(ui, "/triage");
      const row = within(list).getByRole("option");
      expect(row.getAttribute("aria-disabled")).toBe("true");
      expect(row.getAttribute("title")).toContain("working folder");
      expect(within(row).getByText("untrusted")).toBeTruthy();
      key(ui.box, "Enter");
      expect(ui.box.value).toBe("/triage");
    });

    test("Enter during IME composition does nothing", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/pwd");
      key(ui.box, "Enter", { isComposing: true } as KeyboardEventInit);
      await flush();
      expect(ui.box.value).toBe("/pwd");
      expect(picker("Commands")).toBeTruthy();
    });

    test("clicking a row chooses it", async () => {
      const ui = await chat(false);
      const list = await openPicker(ui, "/label");
      fireEvent.click(within(list).getByRole("option"));
      await waitFor(() => expect(ui.box.value).toBe("/label "));
    });
  });

  describe("the $ picker", () => {
    test("a dollar and a letter open the skills, and a choice inserts the token", async () => {
      const ui = await chat(false);
      await openPicker(ui, "use $pdf", "Skills");
      key(ui.box, "Enter");
      await waitFor(() => expect(ui.box.value).toBe("use $pdf-report "));
      await waitUntilGone(() => body().queryByRole("listbox"));
    });

    test.each(["$5", "costs $5", "a$b", "$"])("%j does not open it", async (text) => {
      const ui = await chat(false);
      type(ui.box, text);
      await flush();
      expect(body().queryByRole("listbox")).toBeNull();
    });

    test("Ctrl+Shift+K opens the skills with a search box, and the choice goes in at the caret", async () => {
      const ui = await chat(false);
      type(ui.box, "hello");
      key(ui.box, "K", { ctrlKey: true, shiftKey: true });
      const search = await waitFor(() => body().getByRole("combobox", { name: "Search skills" }));
      expect(within(picker("Skills")).getAllByRole("option").length).toBe(6);
      fireEvent.change(search, { target: { value: "house" } });
      await waitFor(() => expect(optionNames(picker("Skills"))).toEqual(["$house-style"]));
      key(search, "Enter");
      await waitFor(() => expect(ui.box.value).toBe("hello $house-style "));
    });

    test("Escape in the shortcut's search closes it and gives the box the focus back", async () => {
      const ui = await chat(false);
      key(ui.box, "K", { ctrlKey: true, shiftKey: true });
      const search = await waitFor(() => body().getByRole("combobox", { name: "Search skills" }));
      key(search, "Escape");
      await waitUntilGone(() => body().queryByRole("listbox"));
      expect(document.activeElement).toBe(ui.box);
    });
  });

  describe("running a command", () => {
    test("a command that asks first opens a dialog: Cancel runs nothing", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/archive");
      key(ui.box, "Enter");
      const dialog = await waitFor(() => body().getByRole("alertdialog", { name: "Run /archive?" }));
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitUntilGone(() => body().queryByRole("alertdialog"));
      expect(ui.box.value).toBe("/archive");
      expect((await ui.client.sessions.get({ sessionId: ui.sessionId })).session.state).toBe("active");
    });

    test("a command that asks first runs again with confirmed when the person says Run", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/archive");
      key(ui.box, "Enter");
      const dialog = await waitFor(() => body().getByRole("alertdialog", { name: "Run /archive?" }));
      fireEvent.click(within(dialog).getByRole("button", { name: "Run" }));
      await waitFor(async () => expect((await ui.client.sessions.get({ sessionId: ui.sessionId })).session.state).toBe("closed"));
    });

    test("a !prompt message queues behind a running turn", async () => {
      const ui = await chat(true);
      type(ui.box, "!review security");
      key(ui.box, "Enter");
      await waitFor(() => ui.form.getByRole("button", { name: "Queued messages (1)" }));
      expect(ui.box.value).toBe("");
    });

    test("a !prompt message starts a turn when the session is idle", async () => {
      const ui = await chat(false);
      type(ui.box, "!summarize notes.md");
      key(ui.box, "Enter");
      await waitFor(async () => expect(await turnsOf(ui)).toHaveLength(1));
      await waitFor(() => expect(ui.view.getAllByText(/!summarize notes\.md/).length).toBeGreaterThan(0));
    });

    test("a client command does what the app is asked: /queue expands the queue card", async () => {
      const ui = await chat(true);
      await ui.client.turns.start({ sessionId: ui.sessionId, message: "waits" });
      await waitFor(() => ui.form.getByRole("button", { name: "Queued messages (1)" }));
      fireEvent.click(ui.form.getByRole("button", { name: "Queued messages (1)" }));
      type(ui.box, "/queue");
      await waitFor(() => expect(commandNames(picker("Commands"))).toContain("/queue"));
      key(ui.box, "Enter");
      await waitFor(() => expect(ui.form.getByRole("button", { name: "Queued messages (1)" }).getAttribute("aria-expanded")).toBe("true"));
    });

    test("/theme dark changes the theme", async () => {
      const ui = await chat(false);
      type(ui.box, "/theme dark");
      key(ui.box, "Enter");
      await waitFor(() => expect(document.documentElement.classList.contains("dark")).toBe(true));
      document.documentElement.classList.remove("dark");
    });

    test("/help opens the list of commands, grouped, with a search", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/help");
      key(ui.box, "Enter");
      const dialog = await waitFor(() => body().getByRole("dialog", { name: "Commands" }));
      await waitFor(() => expect(dialog.querySelector('section[aria-label="Built in"]')).not.toBeNull());
      fireEvent.change(within(dialog).getByRole("searchbox", { name: "Search commands" }), { target: { value: "archive" } });
      await waitFor(() => expect(within(dialog).getAllByRole("listitem").map((row) => row.getAttribute("data-command"))).toEqual(["archive", "restore"]));
    });

    test("an unknown command keeps the draft and shows suggestions without falling through to turns.start", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/renam");
      key(ui.box, "Escape");
      await waitUntilGone(() => body().queryByRole("listbox"));
      key(ui.box, "Enter");
      await waitFor(() => body().getByText(/Unknown command \/renam\. Did you mean \/rename/));
      expect(ui.box.value).toBe("/renam");
    });

    test("a path is sent as typed, with no word about commands", async () => {
      const ui = await chat(false);
      type(ui.box, "/etc/hosts");
      await waitFor(() => body().getByText("No command matches."));
      key(ui.box, "Enter");
      await waitFor(() => ui.view.getByText("You said: /etc/hosts"), { timeout: 3000 });
      expect(body().queryByText(/Unknown command/)).toBeNull();
    });

    test("wrong arguments show the usage under the box and keep the draft", async () => {
      const ui = await chat(false);
      type(ui.box, "/label ");
      key(ui.box, "Enter");
      await waitFor(() => expect(ui.view.container.querySelector("[data-slot=chat-composer-context-menu] [data-slot=command-usage]")?.textContent).toContain("Usage: /label <key>=<value>"));
      expect(ui.box.value).toBe("/label ");
    });

    test("a client command whose action throws ends the run: a notice, the draft stays and Enter works again", async () => {
      const ui = await chat(false);
      const client = ui.client as unknown as { commands: { run: (params: unknown) => Promise<unknown> }; sessions: { workspace: { get: () => Promise<unknown> } } };
      const run = client.commands.run;
      client.commands.run = async (params) => ((params as { command: string }).command === "pwd" ? { kind: "client", clientAction: "open_workspace", arguments: {} } : run(params));
      client.sessions.workspace.get = async () => {
        throw new Error("the network is down");
      };
      await openPicker(ui, "/pwd");
      key(ui.box, "Escape");
      await waitUntilGone(() => body().queryByRole("listbox"));
      key(ui.box, "Enter");
      await waitFor(() => body().getByText(/the network is down/));
      expect(ui.box.value).toBe("/pwd");
      client.sessions.workspace.get = async () => ({ path: null });
      key(ui.box, "Enter");
      await waitFor(() => body().getByText("This session has no working folder yet."));
    });

    test("a prompt name typed as /triage is refused as an unknown command and keeps the draft", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/triage");
      key(ui.box, "Enter");
      await waitFor(() => ui.view.getByText(/Unknown command \/triage/));
      expect(ui.box.value).toBe("/triage");
    });

    test("an action that fails shows its words, and the draft stays", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/stop");
      key(ui.box, "Escape");
      await waitUntilGone(() => body().queryByRole("listbox"));
      key(ui.box, "Enter");
      await waitFor(() => ui.view.getByText("No turn is running."));
      expect(ui.box.value).toBe("/stop");
    });
  });

  describe("the confirmation of a command", () => {
    const probe = () => {
      const seen: { confirm: Confirm; run: (name: string) => Promise<string> } = { confirm: { kind: ConfirmKind.Closed }, run: async () => "" };
      const client = { commands: { run: async () => Promise.reject(new AgentError({ code: "command_needs_confirmation", message: "sure?", details: null })) } } as unknown as AgentClient;
      function Probe() {
        const runner = useRunCommand({ sessionId: "s", onStarted: () => undefined, perform: async () => undefined });
        seen.confirm = runner.confirm;
        seen.run = (name) => runner.run({ name, arguments: "" });
        return null;
      }
      const view = render(
        <ClientProvider value={{ client, mode: "demo", label: "t" }}>
          <QueryClientProvider client={createQueryClient()}>
            <Probe />
          </QueryClientProvider>
        </ClientProvider>,
      );
      return { seen, view };
    };

    test("a second run cancels the question still open", async () => {
      const { seen } = probe();
      const first = seen.run("archive");
      await waitFor(() => expect(seen.confirm.kind).toBe(ConfirmKind.Asking));
      const second = seen.run("delete");
      expect(await first).toBe("keep");
      await waitFor(() => expect(seen.confirm.kind === ConfirmKind.Asking && seen.confirm.line.name).toBe("delete"));
      if (seen.confirm.kind === ConfirmKind.Asking) {
        seen.confirm.answer(false);
      }
      expect(await second).toBe("keep");
    });

    test("leaving the page answers the question as cancelled", async () => {
      const { seen, view } = probe();
      const run = seen.run("archive");
      await waitFor(() => expect(seen.confirm.kind).toBe(ConfirmKind.Asking));
      view.unmount();
      expect(await run).toBe("keep");
    });
  });

  describe("the + menu's lists", () => {
    const openSub = async (ui: Ui, name: string) => {
      fireEvent.click(ui.form.getByRole("button", { name: "Add" }));
      const menu = await waitFor(() => body().getByRole("menu"));
      fireEvent.click(within(menu).getByRole("menuitem", { name: new RegExp(`^${name}`) }));
      return waitFor(() => body().getByRole("group", { name }));
    };

    test("Commands lists its items grouped by origin, and search narrows them", async () => {
      const ui = await chat(false);
      const sub = await openSub(ui, "Commands");
      await waitFor(() => within(sub).getByText("Built in"));
      fireEvent.change(within(sub).getByRole("combobox", { name: "Search commands" }), { target: { value: "archive" } });
      await waitFor(() => expect(within(sub).getAllByRole("option").map((item) => item.querySelector("span.font-mono")?.textContent)).toEqual(["/archive", "/restore"]));
    });

    test("Prompts lists its items grouped by origin, and choosing one puts its !name token in the box", async () => {
      const ui = await chat(false);
      const promptsSub = await openSub(ui, "Prompts");
      await waitFor(() => within(promptsSub).getByText("Working folder (untrusted)"));
      fireEvent.click(await waitFor(() => within(promptsSub).getByRole("option", { name: /^!review/ })));
      await waitFor(() => expect(ui.box.value).toBe("!review "));
    });

    test("choosing a command that needs arguments puts its name in the box; one that needs none runs", async () => {
      const ui = await chat(false);
      let sub = await openSub(ui, "Commands");
      fireEvent.click(await waitFor(() => within(sub).getByRole("option", { name: /^\/label/ })));
      await waitFor(() => expect(ui.box.value).toBe("/label "));
      type(ui.box, "");
      sub = await openSub(ui, "Commands");
      fireEvent.click(await waitFor(() => within(sub).getByRole("option", { name: /^\/pwd/ })));
      await waitFor(() => body().getByText(new RegExp(`Agent Harness/${ui.sessionId}`)));
    });

    test("choosing a skill puts its token in the box", async () => {
      const ui = await chat(false);
      const sub = await openSub(ui, "Skills");
      fireEvent.click(await waitFor(() => within(sub).getByRole("option", { name: /^\$release-notes/ })));
      await waitFor(() => expect(ui.box.value).toBe("$release-notes "));
    });

    test("/tools opens the Tools modal over the chat", async () => {
      const ui = await chat(false);
      await openPicker(ui, "/tools");
      key(ui.box, "Enter");
      await waitFor(() => within(document.body).getByRole("dialog", { name: "Tools" }));
      expect(window.location.hash).not.toContain("settings");
    });
  });
}
