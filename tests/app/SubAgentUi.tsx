import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import axe from "axe-core";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { gitBranchesApi } from "@agent-harness/app/client/GitBranches";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { closeSubAgentMenu, openSubAgentMenu } from "@agent-harness/app/features/subagents";
import { busTiming } from "@agent-harness/app/features/events/useBusInvalidation";
import { ClientActionId, HANDLERS } from "@agent-harness/app/features/chat/ClientActions";
import type { ActionEnv } from "@agent-harness/app/features/chat/ClientActions";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";


const body = () => within(document.body);

async function swarm(message = "delegate a swarm", copies = 1) {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  const { client } = connection;
  const { session } = await client.sessions.create({ title: "Lead" });
  await client.turns.start({ sessionId: session.id, message });
  const wanted = message.includes("swarm") ? ["final_answer", "awaiting_approval", "running", "failed"] : message.includes("delegate") ? ["final_answer"] : [];
  await waitFor(async () => expect((await client.sessions.children({ sessionId: session.id })).items.map((child): string | null => child.turnState)).toEqual(wanted));
  const children = (await client.sessions.children({ sessionId: session.id })).items;
  if (copies > 1) {
    const items = Array.from({ length: copies }, (_, i) => ({ ...children[0]!, id: "writer-" + String(i).padStart(3, "0") }));
    spyOn(client.sessions, "children").mockResolvedValue({ items } as Awaited<ReturnType<typeof client.sessions.children>>);
  }
  window.location.hash = `#/sessions/${session.id}`;
  const view = render(<App connection={connection} />);
  const box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement);
  const form = within(box.closest("form")!);
  return { client, sessionId: session.id, children, view, form };
}

const chipOf = (ui: { form: ReturnType<typeof within> }, name: RegExp) => ui.form.getByRole("button", { name });
const openTree = async (ui: Awaited<ReturnType<typeof swarm>>) => {
  fireEvent.click(await waitFor(() => chipOf(ui, /subagents/)));
  return await waitFor(() => body().getByRole("dialog", { name: "Subagents" }));
};
const rows = (tree: HTMLElement): HTMLElement[] => [...tree.querySelectorAll<HTMLElement>("[data-slot=subagent]")];
const states = (tree: HTMLElement): (string | null)[] => rows(tree).map((row) => row.getAttribute("data-state"));

export function subAgentTests(): void {
  const saved = { ...busTiming };
  beforeEach(() => {
    window.location.hash = "";
    busTiming.debounceMs = 20;
  });
  afterEach(() => {
    Object.assign(busTiming, saved);
    closeSubAgentMenu();
    cleanup();
  });

  describe("the subagent chip", () => {
    test("there is none while the session has no subagents", async () => {
      const ui = await swarm("hello");
      await waitFor(() => ui.form.getByRole("button", { name: "Send" }));
      expect(ui.form.queryByRole("button", { name: /subagent/ })).toBeNull();
    });

    test("it counts the subagents and says how the group stands: one waits for approval", async () => {
      const ui = await swarm();
      const chip = await waitFor(() => chipOf(ui, /4 subagents/));
      expect(chip.getAttribute("data-state")).toBe("blocked");
      expect(chip.textContent).toContain("Needs you");
    });

    test("one subagent that is done reads singular and done", async () => {
      const ui = await swarm("delegate it");
      const chip = await waitFor(() => chipOf(ui, /^1 subagent/));
      expect(chip.getAttribute("data-state")).toBe("done");
    });
  });

  describe("the tree", () => {
    test("it lists the subagents oldest first, each with its state", async () => {
      const ui = await swarm();
      const tree = await openTree(ui);
      expect(states(tree)).toEqual(["done", "blocked", "working", "unknown"]);
      expect(rows(tree).map((row) => row.getAttribute("data-session"))).toEqual(ui.children.map((child) => child.id));
    });

    test("a large subagent menu pages summaries before reading individual Git details", async () => {
      const ui = await swarm("delegate a swarm", 128);
      const branches = spyOn(gitBranchesApi(ui.client), "list").mockResolvedValue({ repos: [] });
      const tree = await openTree(ui);
      await waitFor(() => expect(rows(tree)).toHaveLength(8));
      fireEvent.click(within(tree).getByRole("button", { name: "Next" }));
      expect(rows(tree)[0]?.dataset.session).toBe("writer-008");
      expect(branches.mock.calls.some(([request]) => request.sessionId.startsWith("writer-"))).toBe(false);
      fireEvent.click(within(rows(tree)[0]!).getByRole("button", { name: "Details" }));
      await waitFor(() => expect(branches).toHaveBeenCalledWith({ sessionId: "writer-008" }));
    });

    test("a row has the agent, the task and what it used", async () => {
      const ui = await swarm();
      spyOn(gitBranchesApi(ui.client), "list").mockResolvedValue({
        repos: [{ path: "/workspace", current: "feature/agent-popup", dirty: false, branches: [] }],
      });
      const tree = await openTree(ui);
      const first = within(rows(tree)[0]!);
      expect(first.getByText("researcher")).toBeTruthy();
      expect(first.getByText("Survey the sources")).toBeTruthy();
      expect(first.getByText("1 turn, 160 tokens, $0.0004")).toBeTruthy();
      expect(first.getByText("Done (unseen)")).toBeTruthy();
      await waitFor(() => expect(first.getByText("Parent: Lead")).toBeTruthy());
      await waitFor(() => expect(first.getByText("feature/agent-popup")).toBeTruthy());
      await waitFor(() => expect(within(rows(tree)[2]!).getByText("Thinking")).toBeTruthy());
      expect(within(rows(tree)[3]!).getByText("Failed")).toBeTruthy();
    });

    test("a subagent that started others has a chevron: it reads them when opened and hides them when closed", async () => {
      const ui = await swarm();
      const tree = await openTree(ui);
      expect(within(rows(tree)[0]!).queryByRole("button", { name: /Expand/ })).toBeNull();
      expect(rows(tree)).toHaveLength(4);
      const toggle = within(rows(tree)[2]!).getByRole("button", { name: /Expand the subagents of Check the figures/ });
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      fireEvent.click(toggle);
      await waitFor(() => expect(rows(tree)).toHaveLength(5));
      expect(within(rows(tree)[3]!).getByText("Verify one source")).toBeTruthy();
      expect(within(rows(tree)[3]!).getByText("Done (unseen)")).toBeTruthy();
      fireEvent.click(within(rows(tree)[2]!).getByRole("button", { name: /Collapse/ }));
      await waitFor(() => expect(rows(tree)).toHaveLength(4));
    });

    test("a row splits the dock to the right with that child's session and the menu closes", async () => {
      const ui = await swarm();
      const tree = await openTree(ui);
      const link = within(rows(tree)[0]!).getByText("Survey the sources").closest("a")!;
      expect(link.getAttribute("href")).toBe(`#/sessions/${ui.children[0]!.id}?placement=right`);
      fireEvent.click(link);
      await waitUntilGone(() => body().queryByRole("dialog", { name: "Subagents" }));
    });

    test("a row's More options menu offers Open here, Split right and Split down", async () => {
      const ui = await swarm();
      const tree = await openTree(ui);
      const more = within(rows(tree)[0]!).getByRole("button", { name: /More options for researcher/ });
      fireEvent.click(more);
      const menu = await waitFor(() => body().getByRole("menu"));
      expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Open here", "Split right", "Split down"]);
    });
  });

  describe("the session picker", () => {
    test("with a subagent open it lists the Parent item and the sibling subagents, not 'No session matches'", async () => {
      const ui = await swarm();
      ui.view.unmount();
      const connection: Connection = { mode: "demo", client: ui.client, label: "Demo data (in memory)", dispose: async () => {} };
      window.location.hash = `#/sessions/${ui.children[0]!.id}`;
      const view = render(<App connection={connection} />);
      const picker = await waitFor(() => {
        const button = view.getByRole("button", { name: "Choose a session" });
        expect(button.textContent).toBe(ui.children[0]!.title ?? "Untitled session");
        return button;
      });
      fireEvent.click(picker);
      const list = await waitFor(() => body().getByRole("listbox"));
      await waitFor(() => within(list).getByText("Parent: Lead"));
      await waitFor(() => within(list).getByText("Subagents"));
      expect(within(list).getAllByText(ui.children[1]!.title ?? "Untitled session").length).toBeGreaterThan(0);
      expect(body().queryByText("No session matches.")).toBeNull();
    });
  });

  describe("approval", () => {
    test("a subagent that waits says so, and its badge opens that subagent's chat, which shows the ask", async () => {
      const ui = await swarm();
      const tree = await openTree(ui);
      const waiting = ui.children[1]!;
      const badge = within(rows(tree)[1]!).getByRole("link", { name: /Approval needed/ });
      expect(badge.getAttribute("href")).toBe(`#/sessions/${waiting.id}`);
      fireEvent.click(badge);
      await waitFor(() => expect(window.location.hash).toBe(`#/chats/sessions/${waiting.id}`));
      await waitFor(() => body().getByRole("region", { name: "Approval for write_note" }));
      expect(body().getAllByRole("region", { name: /Approval for/ })).toHaveLength(1);
    });

    test("only the subagents that wait carry the badge", async () => {
      const ui = await swarm();
      const tree = await openTree(ui);
      expect(within(tree).getAllByRole("link", { name: /Approval needed/ })).toHaveLength(1);
    });
  });

  describe("live updates", () => {
    test("the chip and the rows follow a subagent that ends: answered, then canceled", async () => {
      const ui = await swarm();
      const tree = await openTree(ui);
      expect(chipOf(ui, /4 subagents/).getAttribute("data-state")).toBe("blocked");
      const [, writer, analyst] = ui.children;
      const ask = (await ui.client.approvals.list({ sessionId: writer!.id })).items[0]!;
      await ui.client.approvals.answer({ sessionId: writer!.id, askId: ask.askId, approved: true });
      await waitFor(() => expect(states(tree)).toEqual(["done", "done", "working", "unknown"]));
      expect(chipOf(ui, /4 subagents/).getAttribute("data-state")).toBe("working");
      await ui.client.turns.cancel({ sessionId: analyst!.id });
      await waitFor(() => expect(states(tree)).toEqual(["done", "done", "unknown", "unknown"]));
      expect(chipOf(ui, /4 subagents/).getAttribute("data-state")).toBe("unknown");
    });
  });

  describe("opening a session", () => {
    test("marks it seen once (sessions.mark_seen), and a failure of the call does not reach the screen", async () => {
      const demo = createDemoBackend({ validate: true });
      const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
      const { session } = await connection.client.sessions.create({ title: "Seen" });
      const seen: string[] = [];
      connection.client.sessions.markSeen = async (params) => {
        seen.push(params.sessionId);
        throw new Error("offline");
      };
      window.location.hash = `#/sessions/${session.id}`;
      const view = render(<App connection={connection} />);
      await waitFor(() => view.getByLabelText("Message"));
      expect(seen).toEqual([session.id]);
    });
  });

  describe("the control the /delegates command uses", () => {
    test("openSubAgentMenu opens the menu of the session on screen", async () => {
      const ui = await swarm();
      await waitFor(() => chipOf(ui, /4 subagents/));
      openSubAgentMenu(ui.sessionId);
      await waitFor(() => body().getByRole("dialog", { name: "Subagents" }));
    });

    test("the open_delegates client action of the /delegates command is wired to the menu", async () => {
      const ui = await swarm();
      await waitFor(() => chipOf(ui, /4 subagents/));
      await HANDLERS[ClientActionId.OpenDelegates]({ sessionId: ui.sessionId } as ActionEnv, {});
      await waitFor(() => body().getByRole("dialog", { name: "Subagents" }));
    });

    test("it does not leave the menu waiting to open when there are no subagents", async () => {
      const ui = await swarm("hello");
      openSubAgentMenu(ui.sessionId);
      await waitFor(() => ui.form.getByRole("button", { name: "Send" }));
      expect(body().queryByRole("dialog", { name: "Subagents" })).toBeNull();
    });
  });

  describe("the session settings", () => {
    test("the Details section lists the same subagents, with their states", async () => {
      const ui = await swarm();
      fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Session settings" })));
      const dialog = await waitFor(() => body().getByRole("dialog", { name: "Session settings" }));
      const region = await waitFor(() => within(dialog).getByRole("region", { name: "Subagents" }));
      await waitFor(() => expect(states(region)).toEqual(["done", "blocked", "working", "unknown"]));
    });
  });

  describe("accessibility", () => {
    test("the open menu has no violation", async () => {
      const ui = await swarm();
      const tree = await openTree(ui);
      fireEvent.click(within(rows(tree)[2]!).getByRole("button", { name: /Expand/ }));
      await waitFor(() => expect(rows(tree)).toHaveLength(5));
      const results = await axe.run(document.body, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
      expect(results.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.html).join(" | ")}`)).toEqual([]);
    });
  });
}
