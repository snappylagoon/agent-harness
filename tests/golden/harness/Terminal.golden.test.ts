import { goldenLabel } from "../support/Titles";
import { expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { TerminalOpener } from "@agent-harness/core/Terminals";

import { defineManifest } from "../support/Manifest";
import { LIVE_TEST_MS, bounded, kindOf, liveSuite, withHarness } from "./HarnessHost";
import type { TraceEvent } from "./HarnessHost";

/**
 * G26: the agent's terminal tools on a live in-process host (own loop, Bedrock, the real pty driver). A chat with terminal_open,
 * terminal_send, terminal_wait and terminal_read is asked to open a terminal, run an echo of a random marker and report the output. Asserts
 * structure only: the tool results, the marker in what terminal_read returned, the terminal in the host with the agent as opener, the
 * journal verifier, and the terminal closed when the session ends. The asks are approved the way G20 answers approvals.
 */

export const G26_MANIFEST = defineManifest({
  id: "G26",
  tier: "live",
  lane: "parallel",
  cost: "cents",
  events: [
    { kind: AiAgentEventKind.ToolResult, min: 3 },
    { kind: AiAgentEventKind.TurnEnded, min: 1 },
  ],
});

const TURN_MS = 240_000;
const TOOLS = [BuiltinTool.TerminalOpen, BuiltinTool.TerminalSend, BuiltinTool.TerminalWait, BuiltinTool.TerminalRead];
const INSTRUCTIONS =
  "You drive a terminal. Open one with terminal_open, type the command you are given with terminal_send (enter true), wait for its output with terminal_wait (until idle), " +
  "read it with terminal_read, and report the output in one short sentence. Never ask the user a question.";

const resultsOf = (events: readonly TraceEvent[], name: string): TraceEvent[] =>
  events.filter((event) => kindOf(event) === AiAgentEventKind.ToolResult && (event.e["call"] as { name?: string } | undefined)?.name === name);
const outputOf = (event: TraceEvent): string => String((event.e["call"] as { result?: { output?: string } | null }).result?.output ?? "");

liveSuite(goldenLabel("G26"), () => {
  test(
    "the agent opens a terminal, runs an echo, reads the marker back, and the terminal closes with the session",
    async () => {
      const marker = `golden-${Math.random().toString(36).slice(2, 10)}`;
      await withHarness({ id: "G26", instructions: INSTRUCTIONS, tools: TOOLS, builtinTools: TOOLS, terminals: true }, async (h) => {
        const sessionId = await h.newSession();
        const stop = h.autoAnswer(sessionId);
        try {
          await bounded("G26 turn", TURN_MS, h.host.generate({ caller: h.caller, sessionId, message: `Open a terminal, run: echo ${marker}  and tell me what it printed.` }));
        } finally {
          stop();
        }
        const events = await h.events(sessionId);
        for (const name of [BuiltinTool.TerminalOpen, BuiltinTool.TerminalSend, BuiltinTool.TerminalRead]) {
          expect(resultsOf(events, name).length).toBeGreaterThanOrEqual(1);
        }
        expect(resultsOf(events, BuiltinTool.TerminalRead).some((event) => outputOf(event).includes(marker))).toBe(true);
        const terminals = h.host.listTerminals({ caller: h.caller, sessionId });
        expect(terminals.length).toBeGreaterThanOrEqual(1);
        expect(terminals.every((view) => view.opener === TerminalOpener.Agent && view.ownerSessionId === sessionId)).toBe(true);
        await h.settle([sessionId], G26_MANIFEST);
        await h.host.deleteSession({ caller: h.caller, sessionId });
        expect(h.host.listTerminals({ caller: h.caller })).toEqual([]);
      });
    },
    LIVE_TEST_MS,
  );
});
