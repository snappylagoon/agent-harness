import { goldenLabel } from "../support/Titles";
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";

import { HookDecisionKind, HookDispatcher, HookEvent, HookKind } from "@agent-harness/agent";
import type { HookHandler } from "@agent-harness/agent";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiToolCallState } from "@agent-harness/agent/tools/Call";

import type { AllowEntry } from "../support/AllowList";
import { TRACE_PROBLEM } from "../support/JournalVerifier";
import { defineManifest } from "../support/Manifest";
import { pollUntil } from "../operations/Support";
import { TERMINAL_TURN_STATES } from "@agent-harness/sessions/records/Turn";
import type { ExpectedEvent } from "../support/Manifest";
import { LIVE_TEST_MS, bounded, kindOf, liveSuite, withHarness } from "./HarnessHost";
import type { Harness, TraceEvent } from "./HarnessHost";

/**
 * G23: hooks on a live in-process host (`createHost({ hooks })`, own loop, Bedrock). Three gates decide for real: `pre_tool_use` blocks a
 * call, `user_prompt_submit` adds context, `stop` keeps the turn going once. Asserts the hook records (`hook.started` then
 * `hook.completed`, never `hook.failed`) and the structure each gate causes, never the wording of the model.
 */

const base = (events: readonly ExpectedEvent[]) =>
  defineManifest({ id: "G23", tier: "live", lane: "parallel", cost: "cents", events, forbidden: [AiAgentEventKind.HookFailed] });

const HOOK_PAIR: readonly ExpectedEvent[] = [
  { kind: AiAgentEventKind.HookStarted, min: 1 },
  { kind: AiAgentEventKind.HookCompleted, min: 1 },
];
export const G23_MANIFEST = base([...HOOK_PAIR, { kind: AiAgentEventKind.TurnEnded, min: 1 }]);
export const G23_BLOCK_MANIFEST = base([...HOOK_PAIR, { kind: AiAgentEventKind.ToolResult, min: 1 }]);
// the prompt gate runs on the send path before the turn exists, so its records are not on the turn's trace: only the model call is
export const G23_CONTEXT_MANIFEST = base([{ kind: AiAgentEventKind.ModelRequested, min: 1 }]);
export const G23_STOP_MANIFEST = base([...HOOK_PAIR, { kind: AiAgentEventKind.ModelRequested, min: 2 }, { kind: AiAgentEventKind.ControlApplied, min: 1 }]);

/** The blocked call is expected: the hook denied it, so its `tool.result` is `denied`. */
export const G23_BLOCK_ALLOW = (session: string): readonly AllowEntry[] => [
  { kind: AiAgentEventKind.ToolResult, field: "state", value: AiToolCallState.Denied, session, reason: "the pre_tool_use hook blocks file_write on purpose" },
  { kind: TRACE_PROBLEM, field: "problem", value: "tool_call_count", session, reason: "a denied call is a tool call of the trace, and in no count of dispatched calls" },
];

const TURN_MS = 240_000;
const CONTEXT_MARK = "golden-context-4417";
const FILE = "note.txt";

function gateOf(event: string, id: string, handler: HookHandler, matcher?: string): HookDispatcher {
  const dispatcher = new HookDispatcher();
  dispatcher.register({ id, event, kind: HookKind.Gate, handler, ...(matcher === undefined ? {} : { matcher }) });
  return dispatcher;
}

async function run(h: Harness, message: string): Promise<{ sessionId: string; turnId: string }> {
  const sessionId = await h.newSession();
  const stop = h.autoAnswer(sessionId);
  try {
    const out = await bounded("G23 turn", TURN_MS, h.host.generate({ caller: h.caller, sessionId, message }));
    // the hooks' own records land on the turn before it is read
    await (await h.host.env()).hooks?.idle(out.turn.id, 5000);
    return { sessionId, turnId: out.turn.id };
  } finally {
    stop();
  }
}

const seqOf = (event: TraceEvent): number => Number(event.e["seq"]);
const ofHook = (events: readonly TraceEvent[], kind: string, hookId: string): TraceEvent[] =>
  events.filter((event) => kindOf(event) === kind && event.e["hookId"] === hookId);

/** Every `hook.started` of the hook is followed by its `hook.completed`, and none failed. */
function expectPairs(events: readonly TraceEvent[], hookId: string): void {
  const started = ofHook(events, AiAgentEventKind.HookStarted, hookId);
  const completed = ofHook(events, AiAgentEventKind.HookCompleted, hookId);
  expect(started.length).toBeGreaterThanOrEqual(1);
  expect(completed).toHaveLength(started.length);
  started.forEach((event, index) => expect(seqOf(event)).toBeLessThan(seqOf(completed[index]!)));
  expect(ofHook(events, AiAgentEventKind.HookFailed, hookId)).toHaveLength(0);
}

liveSuite(goldenLabel("G23"), () => {
  test(
    "a pre_tool_use hook that blocks a call stops the tool from running, and the call ends denied",
    async () => {
      const calls: string[] = [];
      const hooks = gateOf(
        HookEvent.PreToolUse,
        "block_write",
        (payload) => {
          calls.push(String((payload as Record<string, unknown>)["tool_name"]));
          return { decision: HookDecisionKind.Block, reason: "writes are not allowed here" };
        },
        "file_write",
      );
      const instructions = `Write the file ${FILE} with the text hi, using file_write. If it is refused, say so in one short sentence and stop.`;
      await withHarness({ id: "G23", hooks, tools: ["file_write"], instructions }, async (h) => {
        const { sessionId } = await run(h, `Create ${FILE}.`);
        const events = await h.events(sessionId);
        expect(calls.length).toBeGreaterThanOrEqual(1);
        expect(existsSync(join(h.box, FILE))).toBe(false);
        const results = events.filter((event) => kindOf(event) === AiAgentEventKind.ToolResult);
        expect(results.length).toBeGreaterThanOrEqual(1);
        for (const result of results) {
          expect((result.e["call"] as { state?: string }).state).toBe(AiToolCallState.Denied);
        }
        expectPairs(events, "block_write");
        await h.settle([sessionId], G23_BLOCK_MANIFEST, G23_BLOCK_ALLOW(sessionId));
      });
    },
    LIVE_TEST_MS,
  );

  test(
    "a user_prompt_submit hook that adds context puts it in the stored message the model reads",
    async () => {
      let called = 0;
      const hooks = gateOf(HookEvent.UserPromptSubmit, "add_context", () => {
        called += 1;
        return { decision: HookDecisionKind.Allow, additional_context: CONTEXT_MARK };
      });
      await withHarness({ id: "G23", hooks, instructions: "Answer in one short sentence." }, async (h) => {
        // the gate is on the send path (`startTurn`); `generate` runs a turn directly and does not pass it
        const sessionId = await h.newSession();
        const started = await h.host.startTurn({ caller: h.caller, sessionId, message: "Say hello." });
        const turnId = started.turn?.id;
        expect(turnId).toBeDefined();
        await pollUntil("the turn ends", async () => {
          const got = await h.host.getTurn({ caller: h.caller, sessionId, turnId: turnId! });
          return TERMINAL_TURN_STATES.includes(got.turn.state) ? got.turn.state : null;
        }, { timeoutMs: TURN_MS });
        const stored = await h.host.getTurn({ caller: h.caller, sessionId, turnId: turnId! });
        expect(called).toBeGreaterThanOrEqual(1);
        expect(JSON.stringify(stored.messages)).toContain(CONTEXT_MARK);
        await h.settle([sessionId], G23_CONTEXT_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );

  test(
    "a stop hook that keeps the turn going makes an extra model step after the first final answer",
    async () => {
      const hooks = gateOf(HookEvent.Stop, "keep_going", (payload) =>
        (payload as Record<string, unknown>)["continues"] === 0 ? { continue: true, reason: "Add one more short sentence." } : { decision: HookDecisionKind.Allow },
      );
      await withHarness({ id: "G23", hooks, instructions: "Answer in one short sentence." }, async (h) => {
        const { sessionId } = await run(h, "Say hello.");
        const events = await h.events(sessionId);
        expect(events.filter((event) => kindOf(event) === AiAgentEventKind.ModelRequested).length).toBeGreaterThanOrEqual(2);
        expect(events.some((event) => kindOf(event) === AiAgentEventKind.ControlApplied)).toBe(true);
        expectPairs(events, "keep_going");
        await h.settle([sessionId], G23_STOP_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );
});
