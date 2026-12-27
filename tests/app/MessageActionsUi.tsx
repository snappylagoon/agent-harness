import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import { TRANSCRIPT_WINDOW } from "@agent-harness/app/features/chat/Transcript";
import type { Connection } from "@agent-harness/app/connection/Connect";
import type { AgentClient } from "@agent-harness/client-sdk";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";


const WAIT = { timeout: 3000 };

type Turn = Awaited<ReturnType<AgentClient["sessions"]["transcript"]>>["items"][number]["turn"];

async function openChat(stored: Partial<Turn> = {}) {
  const demo = createDemoBackend({ validate: true });
  const client: AgentClient = {
    ...demo.client,
    sessions: {
      ...demo.client.sessions,
      transcript: async (params) => {
        const result = await demo.client.sessions.transcript(params);
        return { ...result, items: result.items.map((item) => ({ ...item, turn: { ...item.turn, ...stored } })) };
      },
    },
  };
  const connection: Connection = { mode: "demo", client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  const { session } = await connection.client.sessions.create({});
  await connection.client.turns.start({ sessionId: session.id, message: "first" });
  window.location.hash = `#/sessions/${session.id}`;
  const view = render(<App connection={connection} />);
  await waitFor(() => view.getByText("You said: first"), WAIT);
  await waitFor(() => view.getAllByRole("button", { name: "Message options" }), WAIT);
  const messages = () => [...view.container.querySelectorAll<HTMLElement>("[data-slot=message]")];
  return { view, client: connection.client, sessionId: session.id, user: () => within(messages()[0]!), assistant: () => within(messages()[1]!) };
}

const clipboard = (): string[] => {
  const written: string[] = [];
  Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void written.push(text) }, configurable: true });
  return written;
};

export function messageActionsTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => cleanup());

  describe("message actions", () => {
    test.each([
      ["user", 0, ["Copy", "Edit", "Message options"], ["Regenerate", "Good answer", "Bad answer", "Branch from here"]],
      ["assistant", 1, ["Copy", "Good answer", "Bad answer", "Regenerate", "Branch from here", "Message options"], ["Edit"]],
    ] as const)("the %s message shows its actions and not the other's", async (_role, index, present, absent) => {
      const chat = await openChat();
      const message = within(chat.view.container.querySelectorAll<HTMLElement>("[data-slot=message]")[index]!);
      for (const name of present) {
        expect(message.getByRole("button", { name })).toBeTruthy();
      }
      for (const name of absent) {
        expect(message.queryByRole("button", { name })).toBeNull();
      }
      expect(chat.view.container.querySelector("[data-versions]")).toBeNull();
    });

    test.each([
      ["user", "user", "first"],
      ["assistant", "assistant", "You said: first"],
    ] as const)("Copy on the %s message writes its text to the clipboard", async (_role, who, text) => {
      const written = clipboard();
      const chat = await openChat();
      fireEvent.click(chat[who]().getByRole("button", { name: "Copy" }));
      await waitFor(() => expect(written).toEqual([text]));
    });

    test("after Copy the icon is a tick and the name \"Copied\" for a moment, then Copy again", async () => {
      clipboard();
      const chat = await openChat();
      fireEvent.click(chat.assistant().getByRole("button", { name: "Copy" }));
      const copied = await waitFor(() => chat.assistant().getByRole("button", { name: "Copied" }));
      expect(copied.querySelector(".lucide-check")).not.toBeNull();
      expect(chat.view.container.querySelector("[aria-live=polite]:not([class*=dv-live-region])")?.textContent).toContain("Copied");
      await waitFor(() => chat.assistant().getByRole("button", { name: "Copy" }), { timeout: 3000 });
      expect(chat.assistant().getByRole("button", { name: "Copy" }).querySelector(".lucide-copy")).not.toBeNull();
    });

    test("a failed Copy keeps the icon and says why", async () => {
      Object.defineProperty(navigator, "clipboard", { value: { writeText: async () => Promise.reject(new Error("no clipboard")) }, configurable: true });
      const chat = await openChat();
      fireEvent.click(chat.assistant().getByRole("button", { name: "Copy" }));
      await waitFor(() => within(document.body).getByText("no clipboard"));
      expect(chat.assistant().queryByRole("button", { name: "Copied" })).toBeNull();
    });

    test("the tooltips of the message actions open below the buttons", async () => {
      const chat = await openChat();
      const button = chat.assistant().getByRole("button", { name: "Good answer" });
      fireEvent.pointerEnter(button, { pointerType: "mouse" });
      fireEvent.mouseEnter(button);
      fireEvent.focus(button);
      const tip = await waitFor(() => document.body.querySelector("[data-slot=tooltip-content]")!);
      expect(tip.getAttribute("data-side")).toBe("bottom");
    });

    test("the rating is set, shown as pressed, and cleared by pressing it again", async () => {
      const chat = await openChat();
      const good = () => chat.assistant().getByRole("button", { name: "Good answer" });
      fireEvent.click(good());
      await waitFor(() => expect(good().getAttribute("aria-pressed")).toBe("true"), WAIT);
      expect(chat.assistant().getByRole("button", { name: "Bad answer" }).getAttribute("aria-pressed")).toBe("false");
      fireEvent.click(good());
      await waitFor(() => expect(good().getAttribute("aria-pressed")).toBe("false"), WAIT);
    });

    test("paging out a regenerated answer leaves the composer idle", async () => {
      const chat = await openChat();
      fireEvent.click(chat.assistant().getByRole("button", { name: "Regenerate" }));
      await waitFor(() => chat.assistant().getByRole("group", { name: "Answer, version 2 of 2" }), WAIT);
      for (let i = 1; i <= TRANSCRIPT_WINDOW; i++) {
        fireEvent.change(chat.view.getByLabelText("Message"), { target: { value: `next ${i}` } });
        fireEvent.click(chat.view.getByLabelText("Send"));
        await waitFor(() => chat.view.getByText(`You said: next ${i}`), WAIT);
      }
      await waitUntilGone(() => chat.view.queryByText("You said: first"));
      expect(chat.view.container.querySelectorAll('article[data-turn^="pending:"]').length).toBe(0);
    }, 15000);

    test("regenerating makes a version, and its cycle is on the assistant message only", async () => {
      const chat = await openChat();
      fireEvent.click(chat.assistant().getByRole("button", { name: "Regenerate" }));
      await waitFor(() => chat.assistant().getByRole("group", { name: "Answer, version 2 of 2" }), WAIT);
      expect(within(chat.view.container).queryByRole("group", { name: /^Message/ })).toBeNull();
      fireEvent.click(chat.assistant().getByRole("button", { name: "Previous answer" }));
      await waitFor(() => chat.assistant().getByRole("group", { name: "Answer, version 1 of 2" }), WAIT);
    });

    test("editing makes a version, and its cycle is under the user message only", async () => {
      const chat = await openChat();
      fireEvent.click(chat.user().getByRole("button", { name: "Edit" }));
      fireEvent.change(chat.view.getByLabelText("Edit message"), { target: { value: "second" } });
      fireEvent.click(chat.view.getByText("Regenerate with this"));
      await waitFor(() => chat.user().getByRole("group", { name: "Message, version 2 of 2" }), WAIT);
      await waitFor(() => chat.view.getByText("You said: second"), WAIT);
      expect(chat.assistant().queryByRole("group", { name: /^Answer/ })).toBeNull();
    });

    test("cycling back shows the earlier version and forward the later one", async () => {
      const chat = await openChat();
      fireEvent.click(chat.user().getByRole("button", { name: "Edit" }));
      fireEvent.change(chat.view.getByLabelText("Edit message"), { target: { value: "second" } });
      fireEvent.click(chat.view.getByText("Regenerate with this"));
      await waitFor(() => chat.view.getByText("You said: second"), WAIT);
      await waitFor(() => chat.assistant().getByRole("button", { name: "Message options" }), WAIT);
      fireEvent.click(chat.user().getByRole("button", { name: "Previous message" }));
      await waitFor(() => chat.view.getByText("You said: first"), WAIT);
      expect(chat.view.queryByText("You said: second")).toBeNull();
      fireEvent.click(chat.user().getByRole("button", { name: "Next message" }));
      await waitFor(() => chat.view.getByText("You said: second"), WAIT);
    });

    const optionsOf = async (chat: Awaited<ReturnType<typeof openChat>>, who: "user" | "assistant") => {
      fireEvent.click(chat[who]().getByRole("button", { name: "Message options" }));
      return within(await waitFor(() => chat.view.getByRole("dialog", { name: "Message options" }), WAIT));
    };

    test.each(["user", "assistant"] as const)("the options of the %s message show the turn's model, tokens, cost and a link to its trace", async (who) => {
      const chat = await openChat();
      const options = await optionsOf(chat, who);
      for (const [name, value] of [["Model", "demo:fast"], ["State", "answered"], ["Input tokens", "120"], ["Output tokens", "40"], ["Tokens used (input + output)", "160"], ["Cost", "$0.0004"]]) {
        expect(options.getByText(name!).nextElementSibling?.textContent).toBe(value);
      }
      expect(options.getByRole("link", { name: "Open trace" }).getAttribute("href")).toMatch(new RegExp(`/traces/${chat.sessionId}/`));
      expect(options.getByRole("button", { name: "Copy turn id" })).toBeTruthy();
      expect(options.getByRole("button", { name: "Download trace (JSON lines)" })).toBeTruthy();
    });

    test.each([
      ["link", "Open trace"],
      ["button", "Copy turn id"],
      ["button", "Download trace (JSON lines)"],
    ] as const)("the trace action %s %j is a full-width left-aligned row of the same size", async (role, name) => {
      const chat = await openChat();
      const options = await optionsOf(chat, "assistant");
      const classes = options.getByRole(role, { name }).classList;
      for (const expected of ["w-full", "justify-start", "h-7", "px-2.5"]) {
        expect(classes.contains(expected)).toBe(true);
      }
    });

    test.each([
      ["demo:fast", "demo:fast"],
      [null, "Model not recorded"],
    ] as const)("the model %j of a stored turn is shown as %j", async (model, shown) => {
      const chat = await openChat({ model });
      const options = await optionsOf(chat, "assistant");
      expect(options.getByText("Model").nextElementSibling?.textContent).toBe(shown);
    });

    test("the trace of the turn downloads as JSON lines", async () => {
      const saved: Blob[] = [];
      URL.createObjectURL = (blob: Blob | MediaSource) => {
        saved.push(blob as Blob);
        return "blob:trace";
      };
      URL.revokeObjectURL = () => undefined;
      const chat = await openChat();
      const options = await optionsOf(chat, "assistant");
      fireEvent.click(options.getByRole("button", { name: "Download trace (JSON lines)" }));
      await waitFor(() => expect(saved).toHaveLength(1), WAIT);
      const lines = (await saved[0]!.text()).trimEnd().split("\n");
      expect(lines.length).toBeGreaterThan(1);
      expect(JSON.parse(lines[0]!)).toHaveProperty("e");
    });

    test("Copy turn id writes the id of the turn", async () => {
      const written = clipboard();
      const chat = await openChat();
      const options = await optionsOf(chat, "assistant");
      fireEvent.click(options.getByRole("button", { name: "Copy turn id" }));
      const turnId = chat.view.container.querySelector("article")!.getAttribute("data-turn")!;
      await waitFor(() => expect(written).toEqual([turnId]), WAIT);
    });

    const stateBadgeOf = (chat: Awaited<ReturnType<typeof openChat>>) => chat.view.container.querySelectorAll("[data-slot=message]")[1]!.querySelector("[data-slot=turn-state]");

    test("the answered state has no badge on the assistant message", async () => {
      const chat = await openChat();
      expect(stateBadgeOf(chat)).toBeNull();
    });

    test.each([
      ["failed", "failed"],
      ["canceled", "canceled"],
      ["timed_out", "timed out"],
    ] as const)("a %s turn keeps its badge %j", async (state, label) => {
      const chat = await openChat({ state });
      expect(stateBadgeOf(chat)?.textContent).toBe(label);
    });

    const labelsOf = (chat: Awaited<ReturnType<typeof openChat>>, index: number): string[] =>
      [...chat.view.container.querySelectorAll("[data-slot=message]")[index]!.querySelectorAll("[data-slot=message-footer] button, [data-slot=message-footer] [role=group]")]
        .map((element) => element.getAttribute("aria-label") ?? "")
        .filter((label) => label !== "" && !/^(Previous|Next) /.test(label));

    test("the assistant row is, from the left: the version cycle, copy, the ratings, regenerate, branch, options", async () => {
      const chat = await openChat();
      fireEvent.click(chat.assistant().getByRole("button", { name: "Regenerate" }));
      await waitFor(() => chat.assistant().getByRole("group", { name: "Answer, version 2 of 2" }), WAIT);
      await waitFor(() => chat.assistant().getByRole("button", { name: "Message options" }), WAIT);
      await waitFor(() => expect(labelsOf(chat, 1)).toEqual(["Answer, version 2 of 2", "Copy", "Good answer", "Bad answer", "Regenerate", "Branch from here", "Message options", "Remember this answer"]), WAIT);
    });

    test("the user row is, from the right: the version cycle, options, edit, copy", async () => {
      const chat = await openChat();
      fireEvent.click(chat.user().getByRole("button", { name: "Edit" }));
      fireEvent.change(chat.view.getByLabelText("Edit message"), { target: { value: "second" } });
      fireEvent.click(chat.view.getByText("Regenerate with this"));
      await waitFor(() => chat.user().getByRole("group", { name: "Message, version 2 of 2" }), WAIT);
      await waitFor(() => expect(labelsOf(chat, 0)).toEqual(["Copy", "Edit", "Message options", "Message, version 2 of 2", "Open memory"]), WAIT);
    });

    test.each([
      ["user", 0, "justify-end"],
      ["assistant", 1, "justify-start"],
    ] as const)("the actions of the %s message sit at its %s side", async (_role, index, side) => {
      const chat = await openChat();
      const footer = chat.view.container.querySelectorAll("[data-slot=message]")[index]!.querySelector("[data-slot=message-footer]")!;
      expect(footer.className).toContain(side);
    });

    test("branching from an answer opens a new session with no versions", async () => {
      const chat = await openChat();
      const here = window.location.hash;
      fireEvent.click(chat.assistant().getByRole("button", { name: "Branch from here" }));
      await waitFor(() => expect(window.location.hash).not.toBe(here), WAIT);
      await waitFor(() => within(document.querySelector("main")!).getAllByText("Branch of first"), WAIT);
      await waitUntilGone(() => chat.view.container.querySelector("[data-versions]"));
      expect(chat.view.getAllByText("You said: first")).toBeTruthy();
    });

    test.each([
      ["user", 0],
      ["assistant", 1],
    ] as const)("the %s message's actions are hidden at rest and shown on hover, on focus and while the options are open", async (_role, index) => {
      const chat = await openChat();
      const row = chat.view.container.querySelectorAll<HTMLElement>("[data-slot=message]")[index]!;
      const revealed = (): string | null => row.querySelector("[data-slot=message-actions]")!.getAttribute("data-reveal");
      expect(revealed()).toBe("false");
      fireEvent.pointerEnter(row, { pointerType: "mouse" });
      await waitFor(() => expect(revealed()).toBe("true"));
      fireEvent.pointerLeave(row, { pointerType: "mouse" });
      await waitFor(() => expect(revealed()).toBe("false"));
      fireEvent.pointerEnter(row, { pointerType: "mouse" });
      fireEvent.click(within(row).getByRole("button", { name: "Message options" }));
      await waitFor(() => document.body.querySelector("[data-turn-options]")!);
      fireEvent.pointerLeave(row, { pointerType: "mouse" });
      expect(revealed()).toBe("true");
    });

    test("the options list the model calls folded; the toggle opens a bounded, scrolling list and the model id has a title", async () => {
      const chat = await openChat({ model: "bedrock-eu:eu.anthropic.claude-haiku-5-5" });
      fireEvent.click(chat.assistant().getByRole("button", { name: "Message options" }));
      const popover = await waitFor(() => document.body.querySelector<HTMLElement>("[data-turn-options]")!);
      const toggle = await waitFor(() => within(popover).getByRole("button", { name: /^Model calls \(1\)/ }), WAIT);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      expect(popover.querySelector("ul[aria-label='Model calls']")).toBeNull();
      expect(popover.className).toContain("max-h-");
      expect(popover.className).toContain("overflow-y-auto");
      expect(popover.querySelector("dd[title='bedrock-eu:eu.anthropic.claude-haiku-5-5']")).not.toBeNull();
      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("true");
      const list = popover.querySelector("ul[aria-label='Model calls']")!;
      expect(list.className).toContain("max-h-48");
      expect(list.className).toContain("overflow-y-auto");
      expect(list.querySelectorAll("li").length).toBe(1);
      fireEvent.click(toggle);
      expect(popover.querySelector("ul[aria-label='Model calls']")).toBeNull();
    });
  });
}
