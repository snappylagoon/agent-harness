import { goldenLabel } from "../support/Titles";
import { expect, test } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiJobState } from "@agent-harness/agent/tools/Jobs";
import { SessionJobDelivery } from "@agent-harness/sessions/records";

import { defineManifest } from "../support/Manifest";
import { GATED_TOOL, LIVE_TEST_MS, bounded, kindOf, liveSuite, waitFor, withHarness } from "./HarnessHost";
import type { Harness } from "./HarnessHost";

/**
 * G21: background jobs on a live in-process host (own loop, Bedrock). The tool's work is held open by a gate the test releases, so there
 * is no timing race. Asserts structure only: events, job records, the turns of the session.
 */

export const G21_MANIFEST = defineManifest({
  id: "G21",
  tier: "live",
  lane: "parallel",
  cost: "cents",
  events: [
    { kind: AiAgentEventKind.JobStarted, min: 1 },
    { kind: AiAgentEventKind.TurnEnded, min: 1 },
  ],
});

const TURN_MS = 240_000;
const OPTIONS = {
  id: "G21",
  gatedTool: true,
  runQueuedTurns: true,
  instructions: `Call the tool ${GATED_TOOL} exactly once to build the report. It runs in the background: when it hands you a job handle, tell the person in one short sentence that it is running, and stop.`,
} as const;
const ASK = `Build the report with ${GATED_TOOL}.`;

async function jobsOf(h: Harness, sessionId: string) {
  return await h.host.listJobs({ caller: h.caller, sessionId });
}

/** A turn that starts the job and ends while it still runs. */
async function started(h: Harness) {
  const sessionId = await h.newSession();
  const out = await bounded("G21 first turn", TURN_MS, h.host.generate({ caller: h.caller, sessionId, message: ASK }));
  const [job] = await jobsOf(h, sessionId);
  return { sessionId, turn: out.turn, job: job! };
}

/** A job of the session that is settled (its state is not running) and whose end was delivered. */
async function delivered(h: Harness, sessionId: string, step: string) {
  return await waitFor(step, async () => {
    const [job] = await jobsOf(h, sessionId);
    return job !== undefined && job.state !== AiJobState.Running && job.delivery !== null ? job : undefined;
  });
}

liveSuite(goldenLabel("G21"), () => {
  test(
    "the handle is returned and the turn ends while the job still runs",
    async () => {
      await withHarness(OPTIONS, async (h) => {
        const { sessionId, turn, job } = await started(h);
        expect(h.gate.runs).toBe(1);
        expect(job).toMatchObject({ tool: GATED_TOOL, state: AiJobState.Running, turnId: turn.id });
        expect(job.id).toMatch(/^j_[0-9a-f]{12}$/);
        const events = await h.events(sessionId);
        const startedEvents = events.filter((event) => kindOf(event) === AiAgentEventKind.JobStarted);
        expect(startedEvents).toHaveLength(1);
        expect(startedEvents[0]!.e).toMatchObject({ jobId: job.id, tool: GATED_TOOL });
        expect(events.some((event) => kindOf(event) === AiAgentEventKind.TurnEnded && event.turnId === turn.id)).toBe(true);
        // the job never settled inside the turn
        expect(events.some((event) => kindOf(event) === AiAgentEventKind.JobSettled)).toBe(false);
        h.gate.release();
        await delivered(h, sessionId, "G21 job end delivered (handle test)");
        await h.settle([sessionId], G21_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );

  test(
    "when the job ends its result continues the conversation as a new turn, and job.started comes before any job.settled",
    async () => {
      await withHarness(OPTIONS, async (h) => {
        const { sessionId, turn } = await started(h);
        h.gate.release("report: 42 rows");
        const job = await delivered(h, sessionId, "G21 job end delivered");
        expect(job).toMatchObject({ state: AiJobState.Succeeded, output: "report: 42 rows" });
        expect(job.deliveredTurnId).not.toBeNull();
        const turns = await waitFor("G21 delivery turn listed", async () => {
          const listed = (await h.host.listTurns({ caller: h.caller, sessionId })).items;
          return listed.length >= 2 ? listed : undefined;
        });
        expect(turns.map((item) => item.id)).toContain(job.deliveredTurnId!);
        // the origin turn had ended: the end is a new turn that continues it, never a steer into it
        expect(job.deliveredTurnId).not.toBe(turn.id);
        expect(job.delivery).toBe(SessionJobDelivery.Continuation);
        const kinds = (await h.events(sessionId)).map(kindOf);
        const settled = kinds.indexOf(AiAgentEventKind.JobSettled);
        if (settled !== -1) {
          expect(kinds.indexOf(AiAgentEventKind.JobStarted)).toBeLessThan(settled);
        }
        await h.settle([sessionId], G21_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );

  test(
    "a cancel by id ends the job as canceled",
    async () => {
      await withHarness(OPTIONS, async (h) => {
        const { sessionId, job } = await started(h);
        const out = await h.host.cancelJob({ caller: h.caller, jobId: job.id });
        expect(out.canceled).toBe(true);
        const ended = await delivered(h, sessionId, "G21 canceled job delivered");
        expect(ended.state).toBe(AiJobState.Canceled);
        expect(h.gate.aborted).toBe(true);
        await h.settle([sessionId], G21_MANIFEST);
      });
    },
    LIVE_TEST_MS,
  );
});
