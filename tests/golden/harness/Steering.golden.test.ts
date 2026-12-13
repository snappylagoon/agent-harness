import { goldenLabel } from "../support/Titles";
import { expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { SessionEventKind } from "@agent-harness/sessions/Events";

import type { AllowEntry } from "../support/AllowList";
import { defineManifest } from "../support/Manifest";
import type { ExpectedEvent } from "../support/Manifest";
import { GATED_TOOL, LIVE_TEST_MS, bounded, kindOf, liveSuite, waitFor, withHarness } from "./HarnessHost";
import type { Harness, TraceEvent } from "./HarnessHost";

/**
 * G22: the queue and steering on a live in-process host (own loop, Bedrock). A foreground tool holds the turn open until the test
 * releases its gate, so a message, a steer or a cancel always arrives while the turn runs (no timing race). Asserts order by `seq`
 * and structure, never counts of deltas or the wording of the model.
 */

const base = (events: readonly ExpectedEvent[]) => defineManifest({ id: "G22", tier: "live", lane: "parallel", cost: "cents", events });

/** The common part: a turn started and ended. */
export const G22_MANIFEST = base([{ kind: AiAgentEventKind.TurnEnded, min: 1 }]);
export const G22_QUEUE_MANIFEST = base([
  { kind: SessionEventKind.RequestQueued, min: 1 },
  { kind: SessionEventKind.RequestApplied, min: 1 },
  { kind: AiAgentEventKind.TurnEnded, min: 2 },
]);
export const G22_STEER_MANIFEST = base([
  { kind: AiAgentEventKind.ControlAccepted, min: 1 },
  { kind: AiAgentEventKind.ControlApplied, min: 1 },
  { kind: AiAgentEventKind.TurnEnded, min: 1 },
]);
export const G22_CANCEL_MANIFEST = base([{ kind: AiAgentEventKind.TurnEnded, min: 1, where: { field: "state", value: AiTurnOutcome.Canceled } }]);

/** The cancel is expected: the turn ends `canceled` and its stored row says why. Each entry is consumed by the verifier or reported. */
export const G22_CANCEL_ALLOW = (session: string): readonly AllowEntry[] => [
  { kind: AiAgentEventKind.TurnEnded, field: "state", value: AiTurnOutcome.Canceled, session, reason: "the test canceled the turn on purpose" },
  { kind: SessionEventKind.TurnPersisted, field: "state", value: AiTurnOutcome.Canceled, session, reason: "the canceled turn is stored with its cause" },
];

const TURN_MS = 240_000;
// a running turn takes a steer from the store when it polls (every 2 s by default); a turn released at once can end before the poll, and then
// the steer is never applied: poll fast, and hold the tool for several polls after the steer is sent
const STEER_POLL_S = 0.25;
const STEER_HOLD_MS = 4 * STEER_POLL_S * 1000;
const OPTIONS = {
  id: "G22",
  gatedTool: true,
  gatedForeground: true,
  pollSeconds: STEER_POLL_S,
  instructions: `Call the tool ${GATED_TOOL} exactly once to build the report, wait for it, then answer in one short sentence. For any later message, just answer in one short sentence without calling a tool.`,
} as const;
const ASK = `Build the report with ${GATED_TOOL}.`;

const seqOf = (event: TraceEvent): number => Number(event.e["seq"]);
const first = (events: readonly TraceEvent[], kind: string, requestId?: string): TraceEvent | undefined =>
  events.find((event) => kindOf(event) === kind && (requestId === undefined || event.e["requestId"] === requestId));

/** Start the turn and wait until its tool is running: from here the turn is held open. */
async function held(h: Harness) {
  const sessionId = await h.newSession();
  const out = await h.host.startTurn({ caller: h.caller, sessionId, message: ASK });
  await waitFor("G22 the held tool started", () => (h.gate.runs >= 1 ? true : undefined), TURN_MS);
  return { sessionId, turnId: out.turn!.id };
}

/** Wait until `count` turns of the session have ended. */
async function ended(h: Harness, sessionId: string, count: number, step: string): Promise<readonly TraceEvent[]> {
  return await waitFor(
    step,
    async () => {
      const events = await h.events(sessionId);
      return events.filter((event) => kindOf(event) === AiAgentEventKind.TurnEnded).length >= count ? events : undefined;
    },
    TURN_MS,
    1000,
  );
}

liveSuite(goldenLabel("G22"), () => {
  test(
    "a second message sent while the turn runs is queued, then applied, and its own turn ends",
    async () => {
      await withHarness(OPTIONS, async (h) => {
        const { sessionId } = await held(h);
        const second = await h.host.startTurn({ caller: h.caller, sessionId, message: "Say hello." });
        expect(second.queued).toBe(true);
        h.gate.release();
        const events = await ended(h, sessionId, 2, "G22 both turns ended");
        const queued = first(events, SessionEventKind.RequestQueued, second.request.id);
        const applied = first(events, SessionEventKind.RequestApplied, second.request.id);
        expect(queued).toBeDefined();
        expect(applied).toBeDefined();
        expect(seqOf(queued!)).toBeLessThan(seqOf(applied!));
        await h.settle([sessionId], G22_QUEUE_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );

  test(
    "a steer sent while the turn runs is accepted, then applied before the next model call",
    async () => {
      await withHarness(OPTIONS, async (h) => {
        const { sessionId, turnId } = await held(h);
        await h.host.steer({ caller: h.caller, sessionId, message: "Also mention the word done." });
        await Bun.sleep(STEER_HOLD_MS);
        h.gate.release();
        const events = await ended(h, sessionId, 1, "G22 steered turn ended");
        const accepted = first(events, AiAgentEventKind.ControlAccepted);
        const applied = first(events, AiAgentEventKind.ControlApplied);
        expect(accepted).toBeDefined();
        expect(applied).toBeDefined();
        expect(accepted!.turnId).toBe(turnId);
        expect(seqOf(accepted!)).toBeLessThan(seqOf(applied!));
        await h.settle([sessionId], G22_STEER_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );

  test(
    "a cancel ends the turn with a state that is not completed, and the held tool is aborted",
    async () => {
      await withHarness(OPTIONS, async (h) => {
        const { sessionId, turnId } = await held(h);
        await bounded("G22 cancel", TURN_MS, h.host.cancelTurn({ caller: h.caller, sessionId, turnId }));
        const events = await ended(h, sessionId, 1, "G22 canceled turn ended");
        const end = first(events, AiAgentEventKind.TurnEnded);
        expect(end!.e["state"]).not.toBe(AiTurnOutcome.Completed);
        expect(end!.e["state"]).toBe(AiTurnOutcome.Canceled);
        await waitFor("G22 the held tool saw the abort", () => (h.gate.aborted ? true : undefined), 30_000);
        await h.settle([sessionId], G22_CANCEL_MANIFEST, G22_CANCEL_ALLOW(sessionId));
      });
    },
    LIVE_TEST_MS,
  );
});
