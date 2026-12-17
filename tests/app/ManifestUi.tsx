import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { TurnMessages } from "@agent-harness/app/features/chat/TurnMessages";
import { viewOfTranscript } from "@agent-harness/app/feed/TurnView";
import { SlotsProvider } from "@agent-harness/app/slots/Slot";
import { contributionOf } from "@agent-harness/app/slots/Manifest";
import { resetSession, setSafe } from "@agent-harness/app/slots/Session";
import { createSlotRegistry } from "@agent-harness/app/slots/Slots";
import { DEMO_UI } from "@agent-harness/app/demo/Ui";
import type { DemoUiView } from "@agent-harness/app/demo/Ui";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// What a plugin puts in the app's slots, in the DOM on the demo world (docs/specs/UI_SLOTS.md): the demo's `demo-ui` entries in each slot, the set
// changing under a mounted app (`demo.setUi`, then the window gets focus, as a person returning to it), a bad entry that is ignored, a tool
// renderer beside the approval card, a command button that goes through the commands' own confirmation, and text that stays text.
// Registered by `Ui.test.tsx`.

const WAIT = { timeout: 3000 };

const world = () => {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  return { demo, connection };
};

const open = (hash: string, connection: Connection) => {
  window.location.hash = hash;
  return render(<App connection={connection} />);
};

/** A person comes back to the window: the app refetches what it holds (the plugins' entries among it). */
const refocus = (): void => {
  window.dispatchEvent(new Event("visibilitychange"));
  window.dispatchEvent(new Event("focus"));
};

const entry = (id: string, fields: Record<string, unknown>): DemoUiView => ({ id: `demo-ui/${id}`, owner: "demo-ui", entry: fields });
const nav = (): HTMLElement => document.querySelector<HTMLElement>('nav[aria-label="Main"]')!;
const navNames = (): string[] => [...nav().querySelectorAll("a, button")].map((node) => node.getAttribute("aria-label") ?? "").filter((name) => name !== "");

/** A session with one answered turn that used the `lookup` tool, its chat open. */
async function openChat(connection: Connection) {
  const { session } = await connection.client.sessions.create({});
  const started = await connection.client.turns.start({ sessionId: session.id, message: "use the tool for cats" });
  for await (const _line of connection.client.turns.follow({ sessionId: session.id, turnId: started.turn!.id })) {
    void _line;
  }
  const view = open(`#/sessions/${session.id}`, connection);
  await waitFor(() => view.getByText(/I found 2 notes/), WAIT);
  const messages = () => [...view.container.querySelectorAll<HTMLElement>("[data-slot=message]")];
  return { view, sessionId: session.id, turnId: started.turn!.id, user: () => within(messages()[0]!), assistant: () => within(messages()[1]!) };
}

export function manifestTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => {
    cleanup();
    resetSession();
  });

  describe("plugin entries in the slots", () => {
    test("the demo plugin's entries show in the chat: under both messages, in the header, and as the tool's result", async () => {
      const { connection } = world();
      const chat = await openChat(connection);
      expect(chat.assistant().getByRole("button", { name: "Remember this answer" })).toBeTruthy();
      expect(chat.user().getByRole("button", { name: "Open memory" })).toBeTruthy();
      await waitFor(() => expect(chat.view.container.querySelector("[data-ui-badge=Skills]")?.getAttribute("aria-label")).toMatch(/^Skills: \d+$/), WAIT);
      fireEvent.click(chat.view.getByText(/^Worked/)); // the ended turn folds its steps
      fireEvent.click(within(chat.view.container.querySelector<HTMLElement>("[data-tool=lookup]")!).getByText("Ran lookup"));
      const tool = within(chat.view.container.querySelector<HTMLElement>("[data-tool=lookup]")!);
      await waitFor(() => tool.getByText("use the tool for cats"), WAIT);
      expect(tool.getByText("Source")).toBeTruthy();
      expect(tool.queryByText("Input")).toBeNull(); // the renderer replaced the default body
    });

    test("the sidebar bar and the settings tabs show them, after the Options menu", async () => {
      const { connection } = world();
      const view = open("#/models", connection);
      await waitFor(() => expect(navNames()).toContain("Demo docs"), WAIT);
      expect(navNames()).toEqual(["Options", "Demo docs", "Demo panel", "Models and usage", "Theme"]); // Usage and the theme menu are at the end
      // the settings page has its own sidebar: the plugin's tab is one of its options, under Extensions
      window.location.hash = "#/settings";
      fireEvent.click(await view.findByRole("tab", { name: "Demo plugin" }));
      expect(await view.findByLabelText("Search for")).toBeTruthy();
      expect(view.getByText("Settings of the", { exact: false })).toBeTruthy();
    });

    test("a form submits its action with the values the person typed", async () => {
      const { connection } = world();
      const view = open("#/settings", connection);
      fireEvent.click(await view.findByRole("tab", { name: "Demo plugin" }));
      fireEvent.change(await view.findByLabelText("Search for"), { target: { value: "otters" } });
      fireEvent.click(view.getByRole("button", { name: "Go" }));
      await waitFor(() => expect(window.location.hash).toContain("#/search?q=otters"), WAIT);
    });

    test("a change of the set shows at once, pushed by the host, with no reload and no refocus: an entry goes, another comes", async () => {
      const { demo, connection } = world();
      open("#/models", connection);
      await waitFor(() => expect(navNames()).toContain("Demo docs"), WAIT);
      demo.setUi([DEMO_UI[1]!, entry("fresh", { slot: "app.nav.item", order: 120, kind: "link", label: "Fresh link", route: "/models" })]);
      await waitFor(() => expect(navNames()).toContain("Fresh link"), WAIT);
      expect(navNames()).not.toContain("Demo docs");
      expect(navNames()).toContain("Demo panel");
      demo.setUi([]);
      await waitFor(() => expect(navNames()).not.toContain("Fresh link"), WAIT);
      expect(navNames()).not.toContain("Demo panel");
    });

    test("a malformed entry is ignored with a warning and the page and the good entries stand", async () => {
      const { demo, connection } = world();
      demo.setUi([
        entry("bad-kind", { slot: "app.nav.item", order: 1, kind: "iframe", label: "Bad" }),
        entry("bad-url", { slot: "app.nav.item", order: 2, kind: "link", label: "Script", url: "javascript:alert(1)" }),
        entry("not-an-object", {}),
        DEMO_UI[0]!,
      ]);
      const warned = spyOn(console, "warn").mockImplementation(() => {});
      try {
        open("#/models", connection);
        await waitFor(() => expect(navNames()).toContain("Demo docs"), WAIT);
        expect(navNames()).not.toContain("Bad");
        expect(navNames()).not.toContain("Script");
        expect(warned.mock.calls.filter((call) => String(call[0]).startsWith("UI entry skipped"))).toHaveLength(3);
        expect(document.body.textContent).toContain("Models and prices");
      } finally {
        warned.mockRestore();
      }
    });

    test("a served entry the app cannot build shows a placeholder naming its plugin, and Retry asks the host again", async () => {
      const { demo, connection } = world();
      demo.setUi([entry("bad-kind", { slot: "app.nav.item", order: 1, kind: "iframe", label: "Bad" })]);
      const warned = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const view = open("#/models", connection);
        await waitFor(() => expect(view.container.querySelector("[data-ui-placeholder=demo-ui]")).not.toBeNull(), WAIT);
        const placeholder = view.container.querySelector<HTMLElement>("[data-ui-placeholder=demo-ui]")!;
        expect(placeholder.textContent).toContain("demo-ui");
        const asked = () => demo.calls.filter((call) => call.method === "ui.contributions.list").length;
        const before = asked();
        fireEvent.click(within(placeholder).getByRole("button", { name: "Retry" }));
        await waitFor(() => expect(asked()).toBeGreaterThan(before), WAIT);
      } finally {
        warned.mockRestore();
      }
    });

    test("safe mode asks the host for safe entries and shows a bar that leaves it", async () => {
      const { demo, connection } = world();
      setSafe(true);
      const view = open("#/models", connection);
      const lastParams = () => demo.calls.filter((call) => call.method === "ui.contributions.list").at(-1)?.params;
      await waitFor(() => expect(lastParams()?.["safe"]).toBe(true), WAIT);
      fireEvent.click(await view.findByRole("button", { name: "Leave safe mode" }));
      await waitFor(() => expect(lastParams()?.["safe"]).toBeUndefined(), WAIT);
      expect(view.queryByText(/Safe mode/)).toBeNull();
    });

    test("an answer from another host release applies nothing and offers a reload", async () => {
      const { demo, connection } = world();
      let answers = 0;
      const list = demo.client.ui.contributions.list;
      const client = { ...demo.client, ui: { ...demo.client.ui, contributions: { list: async (params: Parameters<typeof list>[0]) => ({ ...(await list(params)), manifestVersion: ++answers === 1 ? 1 : 2, items: answers === 1 ? DEMO_UI : [] }) } } } as unknown as Connection["client"];
      const view = open("#/models", { ...connection, client });
      await waitFor(() => expect(navNames()).toContain("Demo docs"), WAIT);
      demo.setUi([]);
      await view.findByRole("button", { name: "Reload the app" }, WAIT);
      expect(navNames()).toContain("Demo docs");
    });

    test("a host with no such method leaves the app as it is", async () => {
      const { demo, connection } = world();
      const client = { ...demo.client, ui: undefined } as unknown as Connection["client"];
      const view = open("#/models", { ...connection, client });
      await waitFor(() => view.getByText("Models and prices"), WAIT);
      expect(navNames()).not.toContain("Demo docs");
    });

    test.each([
      ["no", false, 0],
      ["yes", true, 1],
    ])("an address outside the app opens only after the person says so: %s", async (_name, answer, opened) => {
      const { connection } = world();
      const confirmed = spyOn(window, "confirm").mockReturnValue(answer);
      const opener = spyOn(window, "open").mockImplementation(() => null);
      try {
        const view = open("#/models", connection);
        fireEvent.click(await view.findByRole("button", { name: "Demo docs" }));
        expect(confirmed).toHaveBeenCalledTimes(1);
        expect(opener).toHaveBeenCalledTimes(opened);
        if (opened > 0) {
          expect(opener.mock.calls[0]![0]).toBe("https://example.com/docs");
        }
      } finally {
        confirmed.mockRestore();
        opener.mockRestore();
      }
    });
  });

  describe("plugin panels and their text", () => {
    test("a panel is a screen, shown as text, and says so when its plugin goes", async () => {
      const { demo, connection } = world();
      demo.setUi([
        entry("risky", {
          slot: "app.nav.item",
          order: 1,
          kind: "panel",
          title: "Risky",
          blocks: [
            { kind: "key_value", rows: [{ label: "<i>label</i>", value: "<b>bold</b>" }] },
            { kind: "markdown", text: "<script>window.__pwned = 1</script>\n\n<img src=x onerror=\"window.__pwned = 2\">\n\nplain **text**" },
          ],
        }),
      ]);
      const view = open("#/models", connection);
      fireEvent.click(await view.findByRole("link", { name: "Risky" }));
      await waitFor(() => view.getByText("<b>bold</b>"), WAIT);
      expect(view.getByText("<i>label</i>")).toBeTruthy();
      const panel = view.container.querySelector<HTMLElement>("[data-panel]")!;
      expect(panel.querySelector("script, img, b, i")).toBeNull();
      expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
      expect(within(panel).getByText("text").tagName).toBe("STRONG");
      demo.setUi([]);
      refocus();
      await waitFor(() => view.getByText("This panel is not available"), WAIT);
    });
  });

  describe("tool renderers and commands", () => {
    test("a renderer for a tool replaces its Input and Output, and the approval card stays", async () => {
      const { demo, connection } = world();
      demo.setUi([entry("note", { slot: "chat.turn.part.tool", key: "write_note", order: 1, kind: "key_value", title: "Note", rows: [{ label: "Title", value: "${tool.input.title}" }] })]);
      const { session } = await connection.client.sessions.create({});
      const view = open(`#/sessions/${session.id}`, connection);
      fireEvent.change(await view.findByLabelText("Message"), { target: { value: "please approve this note" } });
      fireEvent.click(view.getByLabelText("Send"));
      await waitFor(() => view.getByRole("region", { name: "Approval for write_note" }), WAIT);
      const tool = view.container.querySelector<HTMLElement>("[data-tool=write_note]")!;
      fireEvent.click(tool.querySelector("[data-slot=trace-title]")!);
      await waitFor(() => within(tool).getByText("Demo note"), WAIT);
      expect(within(tool).queryByText("Input")).toBeNull();
      expect(view.getByRole("region", { name: "Approval for write_note" })).toBeTruthy();
    });

    test("a command button runs the session's command, with the turn it was bound to", async () => {
      const { connection } = world();
      const runs: unknown[] = [];
      const client = { ...connection.client, commands: { ...connection.client.commands, run: async (params: Parameters<Connection["client"]["commands"]["run"]>[0]) => (runs.push(params), connection.client.commands.run(params)) } } as Connection["client"];
      const chat = await openChat({ ...connection, client });
      fireEvent.click(chat.assistant().getByRole("button", { name: "Remember this answer" }));
      await waitFor(() => expect(runs).toEqual([{ sessionId: chat.sessionId, command: "remember", arguments: `Pinned ${chat.turnId}` }]), WAIT);
    });

    test("a command that asks first is asked first, and a no changes nothing", async () => {
      const { demo, connection } = world();
      demo.setUi([entry("archive", { slot: "chat.turn.assistant.actions", order: 1, kind: "button", label: "Archive it", action: { type: "command", name: "archive" } })]);
      const chat = await openChat(connection);
      fireEvent.click(chat.assistant().getByRole("button", { name: "Archive it" }));
      const dialog = await waitFor(() => within(document.body).getByRole("alertdialog"), WAIT);
      fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
      await waitUntilGone(() => document.querySelector("[role=alertdialog]"));
      expect((await connection.client.sessions.get({ sessionId: chat.sessionId })).session.state).toBe("active");
    });
  });

  describe("the chat's own slots (contract 2, add-only)", () => {
    const MARK = (slot: string): string => `Marker for ${slot}`;
    const noteOf = (slot: string): DemoUiView => entry(`m-${slot.replaceAll(".", "-")}`, { slot, order: 1, kind: "markdown", text: MARK(slot) });
    const asideOf = (): DemoUiView => entry("m-aside", { slot: "chat.aside", order: 1, kind: "panel", title: "Aside", blocks: [{ kind: "markdown", text: MARK("chat.aside") }] });
    const chipOf = (): DemoUiView => entry("m-chip", { slot: "chat.turn.state.badge", order: 1, kind: "badge", label: "Chip", source: { method: "tools.list" }, reduce: "count" });
    /** `a` comes before `b` in the document. */
    const precedes = (a: Node, b: Node): boolean => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    type Chat = Awaited<ReturnType<typeof openChat>>;
    const turn = (chat: Chat): HTMLElement => chat.view.container.querySelector<HTMLElement>("article[data-turn]")!;
    const messages = (chat: Chat): HTMLElement[] => [...turn(chat).querySelectorAll<HTMLElement>("[data-slot=message]")];
    const mark = (chat: Chat, slot: string): HTMLElement => within(chat.view.container).getByText(MARK(slot));

    /** Where the marker of each slot stands: one structural fact each, against what the app draws there. */
    const PLACES: readonly (readonly [slot: string, check: (chat: Chat, marker: HTMLElement) => void])[] = [
      ["chat.thread.before", (chat, marker) => expect(precedes(marker, turn(chat))).toBe(true)],
      ["chat.thread.after", (chat, marker) => expect(precedes(turn(chat), marker) && !turn(chat).contains(marker)).toBe(true)],
      ["chat.turn.before", (chat, marker) => expect(turn(chat).contains(marker) && precedes(marker, messages(chat)[0]!)).toBe(true)],
      ["chat.turn.after", (chat, marker) => expect(turn(chat).contains(marker) && precedes(messages(chat)[1]!, marker)).toBe(true)],
      ["chat.turn.user.message.before", (chat, marker) => expect(messages(chat)[0]!.contains(marker) && precedes(marker, chat.user().getByText("use the tool for cats"))).toBe(true)],
      ["chat.turn.user.message.after", (chat, marker) => expect(messages(chat)[0]!.contains(marker) && precedes(chat.user().getByText("use the tool for cats"), marker)).toBe(true)],
      ["chat.turn.assistant.message.before", (chat, marker) => expect(messages(chat)[1]!.contains(marker) && precedes(marker, chat.assistant().getByText(/I found 2 notes/))).toBe(true)],
      ["chat.turn.assistant.message.after", (chat, marker) => expect(messages(chat)[1]!.contains(marker) && precedes(chat.assistant().getByText(/I found 2 notes/), marker)).toBe(true)],
    ];

    test.each(PLACES)("%s puts its entry in its place beside what the app draws there", async (slot, check) => {
      const { demo, connection } = world();
      demo.setUi([noteOf(slot)]);
      const chat = await openChat(connection);
      const marker = await waitFor(() => mark(chat, slot), WAIT);
      check(chat, marker);
    });

    test("chat.aside is a column beside the thread, not inside it", async () => {
      const { demo, connection } = world();
      demo.setUi([asideOf()]);
      const chat = await openChat(connection);
      const marker = await waitFor(() => mark(chat, "chat.aside"), WAIT);
      const aside = marker.closest("aside[data-ui-aside-column]")!;
      expect(aside).not.toBeNull();
      expect(aside.contains(turn(chat))).toBe(false);
      expect(aside.parentElement!.contains(turn(chat))).toBe(true);
      expect(within(aside as HTMLElement).getByText("Aside")).toBeTruthy();
    });

    test("chat.thread.empty shows on an empty chat, after the suggestions", async () => {
      const { demo, connection } = world();
      demo.setUi([noteOf("chat.thread.empty")]);
      const { session } = await connection.client.sessions.create({});
      const view = open(`#/sessions/${session.id}`, connection);
      const marker = await waitFor(() => view.getByText(MARK("chat.thread.empty")), WAIT);
      expect(precedes(view.getByRole("group", { name: "Suggestions" }), marker)).toBe(true);
    });

    test.each([
      ["chat.turn.panel", "More"],
      ["chat.turn.history", "History"],
    ])("%s is a section of the turn's options, under its heading", async (slot, heading) => {
      const { demo, connection } = world();
      demo.setUi([noteOf(slot)]);
      const chat = await openChat(connection);
      fireEvent.click(chat.assistant().getByRole("button", { name: "Message options" }));
      const options = within(await waitFor(() => chat.view.getByRole("dialog", { name: "Message options" }), WAIT));
      const section = options.getByText(MARK(slot)).closest<HTMLElement>(`[data-ui-section="${slot}"]`)!;
      expect(within(section).getByText(heading)).toBeTruthy();
    });

    test("chat.turn.state.badge puts its chip in the answer's row, after the options", async () => {
      const { demo, connection } = world();
      demo.setUi([chipOf()]);
      const chat = await openChat(connection);
      const chip = await waitFor(() => {
        const found = messages(chat)[1]!.querySelector<HTMLElement>("[data-ui-badge=Chip]");
        expect(found).not.toBeNull();
        return found!;
      }, WAIT);
      expect(precedes(chat.assistant().getByRole("button", { name: "Message options" }), chip)).toBe(true);
    });

    test("chat.turn.part.reasoning follows the reasoning trace", async () => {
      const demo = createDemoBackend({ validate: true });
      const { session } = await demo.client.sessions.create({ title: "t" });
      const started = await demo.client.turns.start({ sessionId: session.id, message: "use a tool please" });
      for await (const _line of demo.client.turns.follow({ sessionId: session.id, turnId: started.turn!.id })) {
        void _line;
      }
      const transcript = await demo.client.sessions.transcript({ sessionId: session.id });
      const registry = createSlotRegistry();
      registry.register(contributionOf(noteOf("chat.turn.part.reasoning"))! as never);
      const ui = render(
        <SlotsProvider registry={registry}>
          <TurnMessages view={{ ...viewOfTranscript(transcript.items[0]!), reasoning: "first I think" }} />
        </SlotsProvider>,
      );
      expect(precedes(ui.getByText("Thought"), ui.getByText(MARK("chat.turn.part.reasoning")))).toBe(true);
    });

    test("with no entry nothing is added: no column, no section, no chip, and the turn is its two messages", async () => {
      const { demo, connection } = world();
      demo.setUi([]);
      const chat = await openChat(connection);
      fireEvent.click(chat.assistant().getByRole("button", { name: "Message options" }));
      await waitFor(() => chat.view.getByRole("dialog", { name: "Message options" }), WAIT);
      expect(document.querySelector("[data-ui-aside-column], [data-ui-section], [data-ui-badge], [data-ui-button], [data-ui-link]")).toBeNull();
      expect([...turn(chat).children].map((child) => child.getAttribute("data-slot"))).toEqual(["message", "message"]);
    });

    test("an invalid entry for a new slot shows a placeholder instead of its content and the chat stands", async () => {
      const { demo, connection } = world();
      demo.setUi([
        entry("bad", { slot: "chat.turn.panel", order: 1, kind: "button", label: "Nope", action: { type: "app", id: "open_memory" } }),
        entry("worse", { slot: "chat.aside", order: 1, kind: "markdown", text: "not a panel" }),
        noteOf("chat.turn.after"),
      ]);
      const warned = spyOn(console, "warn").mockImplementation(() => {});
      try {
        const chat = await openChat(connection);
        await waitFor(() => mark(chat, "chat.turn.after"), WAIT);
        expect(chat.view.container.querySelectorAll("[data-ui-placeholder=demo-ui]")).toHaveLength(1); // the aside; the turn panel opens only from the message options
        expect(chat.view.queryByText("not a panel")).toBeNull();
        expect(warned.mock.calls.filter((call) => String(call[0]).startsWith("UI entry skipped"))).toHaveLength(2);
      } finally {
        warned.mockRestore();
      }
    });

    test("HTML in a message note is never rendered as HTML", async () => {
      const { demo, connection } = world();
      demo.setUi([entry("risky", { slot: "chat.turn.assistant.message.after", order: 1, kind: "markdown", text: "<script>window.__pwned = 3</script>\n\nan <b>inline</b> tag and **strong** text" })]);
      const chat = await openChat(connection);
      await waitFor(() => chat.assistant().getByText("strong"), WAIT);
      const message = messages(chat)[1]!;
      expect(message.querySelector("script")).toBeNull();
      expect(message.querySelector("b")).toBeNull();
      expect((window as unknown as { __pwned?: number }).__pwned).toBeUndefined();
    });
  });

  describe("contract 4: screens, blocks and data sources", () => {
    const screen = (blocks: readonly unknown[][], extra: Record<string, unknown> = {}) =>
      entry("home", { slot: "app.nav.item", order: 100, kind: "screen", title: "Demo screen", icon: "puzzle", layout: "stack", sections: blocks.map((list, index) => ({ title: `Part ${index + 1}`, blocks: list })), ...extra });
    const openScreen = async (connection: Connection) => {
      const view = open("#/models", connection);
      fireEvent.click(await view.findByRole("link", { name: "Demo screen" }));
      await waitFor(() => expect(window.location.hash).toBe("#/x/demo-ui/home"), WAIT);
      return view;
    };

    test("a screen with two sections shows a table fed by sessions.list", async () => {
      const { demo, connection } = world();
      const { session } = await connection.client.sessions.create({});
      demo.setUi([screen([[{ kind: "table", columns: ["Id"], source: { method: "sessions.list" }, fields: ["id"] }], [{ kind: "markdown", text: "Second part" }]])]);
      const view = await openScreen(connection);
      await waitFor(() => view.getByText(session.id), WAIT);
      expect(view.getByText("Part 1")).toBeTruthy();
      expect(view.getByText("Part 2")).toBeTruthy();
      expect(view.getByText("Second part")).toBeTruthy();
    });

    test("list, stat and tabs blocks: the list shows its items, the stat counts a source, a tab shows its own blocks", async () => {
      const { demo, connection } = world();
      await connection.client.sessions.create({});
      const tabs = { kind: "tabs", tabs: [{ title: "One", blocks: [{ kind: "markdown", text: "in one" }] }, { title: "Two", blocks: [{ kind: "markdown", text: "in two" }] }] };
      demo.setUi([screen([[{ kind: "list", title: "Pages", items: [{ title: "Models", detail: "prices", route: "/models" }] }, { kind: "stat", label: "Chats", source: { method: "sessions.list" }, reduce: "count" }, tabs]])]);
      const view = await openScreen(connection);
      expect(view.getByText("Models").closest("a")?.getAttribute("href")).toBe("#/models");
      await waitFor(() => expect(view.container.querySelector("[data-block=stat]")?.textContent).toContain("1"), WAIT);
      expect(view.getByText("in one")).toBeTruthy();
      fireEvent.click(view.getByRole("tab", { name: "Two" }));
      expect(view.getByText("in two")).toBeTruthy();
      expect(view.queryByText("in one")).toBeNull();
    });

    test.each([
      ["nothing to show", { method: "sessions.list" }, "empty", false],
      ["a read the host refuses", { method: "files.tree", params: { project_id: "x", path: "/nowhere" } }, "error", true],
    ])("source state: %s", async (_name, source, state) => {
      const { demo, connection } = world();
      demo.setUi([screen([[{ kind: "list", source, title_field: "id" }]])]);
      const view = await openScreen(connection);
      await waitFor(() => expect(view.container.querySelector(`[data-source-state=${state}]`)).not.toBeNull(), WAIT);
    });

    test("a form's navigate action moves to the app path", async () => {
      const { demo, connection } = world();
      demo.setUi([screen([[{ kind: "form", fields: [{ name: "q", label: "Query", type: "string" }], submit: { label: "Go models", action: { type: "navigate", to: "/models" } } }]])]);
      const view = await openScreen(connection);
      fireEvent.click(view.getByRole("button", { name: "Go models" }));
      await waitFor(() => expect(window.location.hash).toBe("#/models"), WAIT);
    });

    test("hidden with replaces takes a built-in nav button out and shows nothing itself", async () => {
      const { demo, connection } = world();
      demo.setUi([entry("hide-models", { slot: "app.nav.item", order: 1, kind: "link", label: "Hidden", route: "/models", hidden: true, replaces: "app/models" })]);
      open("#/search", connection);
      await waitFor(() => expect(navNames()).not.toContain("Models and usage"), WAIT);
      expect(navNames()).toContain("Options");
      expect(navNames()).not.toContain("Hidden");
    });

    test("place puts a plugin item in the end group and in the Options menu", async () => {
      const { demo, connection } = world();
      demo.setUi([
        entry("last", { slot: "app.nav.item", order: 1, kind: "link", label: "Last", route: "/models", place: "end" }),
        entry("menu", { slot: "app.nav.item", order: 2, kind: "link", label: "In menu", route: "/models", place: "options" }),
      ]);
      open("#/search", connection);
      await waitFor(() => expect(navNames()).toContain("Last"), WAIT);
      expect(navNames().indexOf("Last")).toBeLessThan(navNames().indexOf("Theme"));
      expect(navNames()).not.toContain("In menu");
    });
  });
}
