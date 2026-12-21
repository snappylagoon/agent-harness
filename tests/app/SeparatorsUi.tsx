import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import type { AgentClient } from "@agent-harness/client-sdk";

import { cleanup, render, waitFor, within } from "./Dom";


const WAIT = { timeout: 3000 };
const SONNET = "bedrock-eu:eu.anthropic.claude-sonnet-5-5";
const HAIKU = "bedrock-eu:eu.anthropic.claude-haiku-5-5";

const settings = (model: string, reasoning: string) => ({ generation: { text: { model, reasoning } } });

async function ended(client: AgentClient, sessionId: string): Promise<void> {
  await waitFor(async () => {
    const turns = (await client.sessions.transcript({ sessionId })).items;
    expect(turns.length).toBeGreaterThan(0);
    expect(turns.every((item) => item.turn.state === "final_answer")).toBe(true);
  }, WAIT);
}

async function say(client: AgentClient, sessionId: string, message: string, withSettings?: Record<string, unknown>): Promise<void> {
  await client.turns.start({ sessionId, message, ...(withSettings === undefined ? {} : { settings: withSettings }) });
  await ended(client, sessionId);
}

async function openChat(connection: Connection, sessionId: string) {
  window.location.hash = `#/sessions/${sessionId}`;
  const view = render(<App connection={connection} />);
  await waitFor(() => view.getByText("You said: second"), WAIT);
  const dividers = () => [...view.container.querySelectorAll<HTMLElement>("article[data-turn]")].map((turn) => [...turn.querySelectorAll("[role=separator]")].map((one) => one.textContent ?? ""));
  return { view, dividers };
}

const connectionOf = (clock?: () => Date, timeZone = "UTC"): Connection => {
  const demo = createDemoBackend({ validate: true, timeZone, ...(clock === undefined ? {} : { clock }) });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

export function separatorsTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => cleanup());

  describe("separators above a turn", () => {
    test.each([
      ["model and reasoning", settings(SONNET, "high"), settings(HAIKU, "low"), "Model changed: Claude Sonnet 5.5 to Claude Haiku 5.5 · Reasoning: High to Low"],
      ["model only", settings(SONNET, "high"), settings(HAIKU, "high"), "Model changed: Claude Sonnet 5.5 to Claude Haiku 5.5"],
      ["reasoning only", settings(SONNET, "high"), settings(SONNET, "low"), "Reasoning: High to Low"],
    ] as const)("%s changed: one divider above the second turn only", async (_name, first, second, text) => {
      const connection = connectionOf();
      const { session } = await connection.client.sessions.create({});
      await say(connection.client, session.id, "first", first);
      await say(connection.client, session.id, "second", second);
      const chat = await openChat(connection, session.id);
      expect(chat.dividers()).toEqual([[], [text]]);
    });

    test("nothing changed: no divider", async () => {
      const connection = connectionOf();
      const { session } = await connection.client.sessions.create({});
      await say(connection.client, session.id, "first", settings(SONNET, "high"));
      await say(connection.client, session.id, "second", settings(SONNET, "high"));
      expect((await openChat(connection, session.id)).dividers()).toEqual([[], []]);
    });

    test.each([
      ["2026-12-02T10:00:00Z", "2026-12-03T09:00:00Z", "Thursday 3 December 2026 (next day)"],
      ["2026-12-02T10:00:00Z", "2026-12-05T09:00:00Z", "Saturday 5 December 2026 (3 days later)"],
      ["2026-12-30T10:00:00Z", "2027-01-02T09:00:00Z", "Saturday 2 January 2027 (3 days later)"],
    ] as const)("a message on another day (%s then %s): %s", async (before, after, text) => {
      let at = new Date(before);
      const connection = connectionOf(() => at);
      const { session } = await connection.client.sessions.create({});
      await say(connection.client, session.id, "first");
      at = new Date(after);
      await say(connection.client, session.id, "second");
      expect((await openChat(connection, session.id)).dividers()).toEqual([[], [text]]);
    });

    test("the day is the local one: 23:30 and 00:30 in Tokyo are the next day, though one UTC day", async () => {
      let at = new Date("2026-12-02T14:30:00Z");
      const connection = connectionOf(() => at, "Asia/Tokyo");
      const { session } = await connection.client.sessions.create({});
      await say(connection.client, session.id, "first");
      at = new Date("2026-12-02T15:30:00Z");
      await say(connection.client, session.id, "second");
      expect((await openChat(connection, session.id)).dividers()).toEqual([[], ["Thursday 3 December 2026 (next day)"]]);
    });

    test("a branch: the divider above its first own turn links to the source session", async () => {
      const connection = connectionOf();
      const { session } = await connection.client.sessions.create({});
      await say(connection.client, session.id, "first");
      const answer = (await connection.client.sessions.transcript({ sessionId: session.id })).items[0]!.messages.findLast((entry) => entry.message.role === "assistant")!;
      const { session: branch } = await connection.client.sessions.branchFromMessage({ sessionId: session.id, messageId: answer.id });
      await say(connection.client, branch.id, "second");
      const chat = await openChat(connection, branch.id);
      await waitFor(() => expect(chat.dividers()[1]![0]).toMatch(/^Branched from first \(timeline /), WAIT);
      expect(chat.dividers()[0]).toEqual([]);
      const link = within(chat.view.container.querySelector<HTMLElement>("[data-separator=branched]")!).getByRole("link", { name: "first" });
      expect(link.getAttribute("href")).toContain(`/sessions/${session.id}`);
    });

    test("manual compaction adds a compacted divider after the last turn", async () => {
      const connection = connectionOf();
      const { session } = await connection.client.sessions.create({});
      await say(connection.client, session.id, "first");
      await say(connection.client, session.id, "second");
      await connection.client.commands.run({ sessionId: session.id, command: "compact" });
      const chat = await openChat(connection, session.id);
      expect(chat.dividers()).toEqual([[], ["Context compacted · 2 turns summarised"]]);
      const secondTurn = chat.view.container.querySelectorAll<HTMLElement>("article[data-turn]")[1]!;
      const separator = secondTurn.querySelector<HTMLElement>("[data-separator=compacted]")!;
      const reply = within(secondTurn).getByText("You said: second");
      expect(Boolean(reply.compareDocumentPosition(separator) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
    });
  });
}
