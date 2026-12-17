import { goldenLabel } from "../support/Titles";
import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { SessionEventKind } from "@agent-harness/sessions/Events";

import { defineManifest } from "../support/Manifest";
import { LIVE_TEST_MS, kindOf, liveSuite, settleDelegations, waitDelegationsSettled, waitFor, withHarness } from "./HarnessHost";
import type { Harness, HarnessOptions, TraceEvent } from "./HarnessHost";

/**
 * G20: agents and sub-agents on a live in-process host (own loop, Bedrock). Asserts structure only: the tool calls, the child sessions and
 * their parent link, the approval raised and answered at the lead, the file on disk, and the journal verifier over every session.
 */

export const G20_MANIFEST = defineManifest({
  id: "G20",
  tier: "live",
  lane: "parallel",
  cost: "cents",
  events: [
    { kind: SessionEventKind.SessionCreated, min: 2 },
    { kind: AiAgentEventKind.ToolResult, min: 1 },
    { kind: AiAgentEventKind.TurnEnded, min: 2 },
  ],
});

const TURN_MS = 240_000;
const SECRET = "tangerine-7731";

const LOOKUP = "version: 1\nagent: lookup\ndescription: Reads a file of the working folder and returns what it holds\ninstructions: Read the file you are asked for with file_read and reply with its content only.\ntools: { enabled: [file_read] }\n";
const SCRIBE = "version: 1\nagent: scribe\ndescription: Writes a file in the working folder\ninstructions: Write the file you are asked for with file_write, then reply done.\ntools: { enabled: [file_write] }\n";

const LEAD_INSTRUCTIONS = "You are a lead. You never read or write files yourself: you hand every file task to the sub-agent tools named agent_* (agent_lookup, agent_scribe), never ask the user a question, then end your turn: a delegation runs in the background and its result arrives later.";
const LEAD = `version: 1\nagent: lead\ndescription: Hands each task to a sub-agent\ninstructions: ${JSON.stringify(LEAD_INSTRUCTIONS)}\ntools: { enabled: [] }\ndelegates: [lookup, scribe]\n`;

const options = (files: Record<string, string> = {}): HarnessOptions => ({
  id: "G20",
  agents: { lead: LEAD, lookup: LOOKUP, scribe: SCRIBE },
  files,
});

/** The calls of a tool that came back (`tool.result`), by tool name. */
const resultsOf = (events: readonly TraceEvent[], name: string): TraceEvent[] =>
  events.filter((event) => kindOf(event) === AiAgentEventKind.ToolResult && (event.e["call"] as { name?: string } | undefined)?.name === name);

/** What a sub-agent answered: the text of its last model reply. */
function finalText(events: readonly TraceEvent[]): string {
  const generated = events.filter((event) => kindOf(event) === AiAgentEventKind.ModelGenerated).at(-1);
  const content = ((generated?.e["generation"] as { message?: { content?: { kind?: string; text?: string }[] } } | undefined)?.message?.content ?? []) as { kind?: string; text?: string }[];
  return content.filter((part) => part.kind === "text").map((part) => part.text ?? "").join("\n");
}

/**
 * One lead turn. Delegations run in the background: the turn ends at once, the children run, and their results come back to the lead as
 * continuation turns. The turn is started detached (`startTurn`): the host then also runs the turn a result queued behind it (`generate`
 * hands that turn back to its caller and runs nothing). So wait for `expected` child sessions to end their turn, for their jobs to be
 * delivered, then for the lead to be idle; the approval answerer runs until then (a child's write is asked after the lead's turn is over).
 */
async function lead(h: Harness, message: string, expected = 1): Promise<{ sessionId: string; turnId: string }> {
  const sessionId = (await h.host.createSession({ caller: h.caller, agent: "lead" })).session.id;
  const stop = h.autoAnswer(sessionId);
  const started = Date.now();
  let state = "";
  const tick = setInterval(() => console.log(`G20 lead ${Math.round((Date.now() - started) / 1000)}s ${state}`), 20_000);
  try {
    const sent = await h.host.startTurn({ caller: h.caller, sessionId, message: `${message} I am away and cannot answer questions.` });
    const turnId = sent.turn?.id ?? "";
    await waitFor("G20 child turns", async () => {
      const kids = await children(h, sessionId);
      state = `children ${kids.length}`;
      if (kids.length < expected) {
        return undefined;
      }
      const ended = await Promise.all(kids.map(async (kid) => (await h.events(kid.id)).some((event) => kindOf(event) === AiAgentEventKind.TurnEnded)));
      return ended.every(Boolean) ? true : undefined;
    }, TURN_MS, 1_000);
    await waitDelegationsSettled(h, sessionId, expected, "G20", TURN_MS, (text) => {
      state = text;
    });
    console.log(`G20 lead and children done in ${Math.round((Date.now() - started) / 1000)}s`);
    return { sessionId, turnId };
  } finally {
    clearInterval(tick);
    stop();
  }
}

async function children(h: Harness, sessionId: string) {
  return await h.host.listSubAgentSessions({ caller: h.caller, sessionId });
}

liveSuite(goldenLabel("G20"), () => {
  test(
    "the lead delegates a lookup: the sub-agent returns the planted value, and its session hangs from the lead's turn",
    async () => {
      await withHarness(options({ "secret.txt": SECRET }), async (h) => {
        const { sessionId, turnId } = await lead(h, "Use agent_lookup to read secret.txt and tell me what it holds.");
        expect(resultsOf(await h.events(sessionId), "agent_lookup")).not.toHaveLength(0);

        const kids = await children(h, sessionId);
        expect(kids).toHaveLength(1);
        expect(finalText(await h.events(kids[0]!.id))).toContain(SECRET);
        // the parent link, on the child's record and on its own session.created event
        expect(kids[0]).toMatchObject({ parentSessionId: sessionId, parentTurnId: turnId });
        const created = (await h.events(kids[0]!.id)).find((event) => kindOf(event) === SessionEventKind.SessionCreated);
        expect(created?.e).toMatchObject({ parentSessionId: sessionId, parentTurnId: turnId });
        expect((await h.events(kids[0]!.id)).some((event) => (event.e["call"] as { name?: string } | undefined)?.name === "file_read")).toBe(true);

        await settleDelegations(h, [sessionId, kids[0]!.id], G20_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );

  test(
    "two sub-agents in one turn: two child sessions with the same parent turn",
    async () => {
      await withHarness(options({ "a.txt": "alpha-1", "b.txt": "beta-2" }), async (h) => {
        const { sessionId, turnId } = await lead(h, "Your first reply must make two agent_lookup tool calls together, in parallel in that one reply: one for a.txt and one for b.txt. Do not wait for the first before making the second.", 2);
        const kids = await children(h, sessionId);
        // the lead may delegate again in a continuation turn: the two of the first turn hang from it, any other from a later one
        expect(kids.filter((kid) => kid.parentTurnId === turnId).length).toBeGreaterThanOrEqual(2);
        expect(kids.every((kid) => kid.parentSessionId === sessionId)).toBe(true);
        expect(resultsOf(await h.events(sessionId), "agent_lookup").length).toBeGreaterThanOrEqual(2);
        await settleDelegations(h, [sessionId, ...kids.map((kid) => kid.id)], G20_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );

  test(
    "a sub-agent's write is approved at the lead: the ask is recorded and the file is on disk",
    async () => {
      await withHarness(options(), async (h) => {
        const { sessionId } = await lead(h, "Use agent_scribe to write the file note.txt with the text hello-golden.");
        const kids = await children(h, sessionId);
        expect(kids.length).toBeGreaterThanOrEqual(1);
        // the ask was raised by the child, answered at the lead
        expect(h.approvals.map((ask) => ask.tool)).toContain("file_write");
        expect(h.approvals.every((ask) => kids.some((kid) => kid.id === ask.raisedSessionId))).toBe(true);
        const target = join(h.box, "note.txt");
        expect(existsSync(target)).toBe(true);
        expect(readFileSync(target, "utf8")).toContain("hello-golden");
        await settleDelegations(h, [sessionId, ...kids.map((kid) => kid.id)], G20_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );
});
