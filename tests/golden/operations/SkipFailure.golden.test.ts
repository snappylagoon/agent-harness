import { goldenLabel } from "../support/Titles";
import { afterAll, expect } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationRunStatus, OperationSkipReason } from "@agent-harness/core/operations/Run";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { SessionTurnState } from "@agent-harness/sessions/records/Turn";

import type { AllowEntry } from "../support/AllowList";
import { defineManifest } from "../support/Manifest";
import { openTitleNodeHost } from "./AgentHost";
import { GOLDEN_TIMEOUT_MS, ask, configureSessionType, liveDescribe, liveTest, logUsage, settleRuns, verify } from "./Support";
import type { GoldenHost } from "./Support";

// G08 (plan section 2): the skip and failure paths of an operation, in one session with two settings of the title aspect.
// Turn 1: the aspect is off, so the run is skipped (disabled): no attempt, no ledger row. Turn 2: the aspect is on with a model
// address that does not exist, so the run fails and the turn still ends with its answer. The journal is verified once, at the end.
const TITLE = OPERATIONS["title.generate"].id;
const BAD_MODEL = "bedrock-eu:eu.anthropic.golden-no-such-model-v0";
const SECOND_TURN = 2;

export const manifest = defineManifest({
  id: "G08",
  tier: "live",
  cost: "cents",
  events: [
    { kind: AiAgentEventKind.TurnEnded, min: 2, where: { field: "state", value: AiTurnOutcome.Completed } },
    { kind: AiAgentEventKind.OperationSkipped, min: 1 },
    { kind: AiAgentEventKind.OperationFailed, min: 1 },
  ],
  runs: [
    { operation: TITLE, status: OperationRunStatus.Skipped, skipReason: OperationSkipReason.Disabled, min: 1 },
    { operation: TITLE, status: OperationRunStatus.Failed, min: 1 },
    // a title that could not be made leaves the first sentence of what the person said: a run with no attempt
    { operation: TITLE, status: OperationRunStatus.Ok, min: 0 },
  ],
});

type World = { readonly golden: GoldenHost; readonly sessionId: string; skippedRunId: string };
let world: World | null = null;

afterAll(async () => {
  await world?.golden.dispose();
});

/** The host and the session, made by the first test that needs them (nothing is opened while LIVE is unset). */
async function open(): Promise<World> {
  if (world === null) {
    const golden = await openTitleNodeHost(manifest.id);
    const { session } = await golden.host.createSession({ caller: golden.caller });
    world = { golden, sessionId: session.id, skippedRunId: "" };
  }
  return world;
}

liveDescribe(goldenLabel("G08"), () => {
  liveTest(
    "an aspect that is off gives a skipped run: disabled, no attempt, no ledger row",
    async () => {
      const w = await open();
      await configureSessionType(w.golden, { title: { enabled: false } });
      const turn = await ask(w.golden, w.sessionId, "Say hello in one short sentence.");
      expect(turn.state).toBe(SessionTurnState.FinalAnswer);
      const [run] = await settleRuns(w.golden, w.sessionId, TITLE);
      expect(run?.status).toBe(OperationRunStatus.Skipped);
      expect(run?.skipReason).toBe(OperationSkipReason.Disabled);
      expect(run?.attempts).toHaveLength(0);
      const calls = await w.golden.host.turnCalls({ caller: w.golden.caller, sessionId: w.sessionId, turnId: turn.turnId });
      expect(calls.items.filter((call) => call.operation?.runId === run?.id)).toHaveLength(0);
      w.skippedRunId = run?.id ?? "";
    },
    GOLDEN_TIMEOUT_MS,
  );

  liveTest(
    "a bad model address on an enabled aspect fails the run, and the turn still ends with its answer",
    async () => {
      const w = await open();
      await configureSessionType(w.golden, { title: { enabled: true, executors: [{ endpoint: ENDPOINT_KINDS.Chat, model: BAD_MODEL }] } });
      const turn = await ask(w.golden, w.sessionId, "Say goodbye in one short sentence.");
      expect(turn.state).toBe(SessionTurnState.FinalAnswer);
      const runs = await settleRuns(w.golden, w.sessionId, TITLE, { min: 2 });
      const failed = runs.find((run) => run.status === OperationRunStatus.Failed);
      expect(failed, "a failed title run").toBeDefined();
      expect(failed?.turnId).toBe(turn.turnId);
      expect(failed?.id).not.toBe(w.skippedRunId);
      const got = await w.golden.host.getTurn({ caller: w.golden.caller, sessionId: w.sessionId, turnId: turn.turnId });
      expect(got.messages.length).toBeGreaterThanOrEqual(2);
    },
    GOLDEN_TIMEOUT_MS,
  );

  liveTest(
    "the journal holds both runs and their events; the failure is the only one the allow-list expects",
    async () => {
      const w = await open();
      const allow: AllowEntry[] = [
        { kind: AiAgentEventKind.OperationFailed, session: w.sessionId, turn: SECOND_TURN, reason: "the title model address is bad on purpose" },
        { kind: TITLE, field: "status", value: OperationRunStatus.Failed, session: w.sessionId, turn: SECOND_TURN, reason: "the attempt on the bad address fails on purpose" },
      ];
      await verify(w.golden, [w.sessionId], manifest, allow);
      await logUsage(w.golden, manifest, "skip and failure", [w.sessionId]);
    },
    GOLDEN_TIMEOUT_MS,
  );
});

