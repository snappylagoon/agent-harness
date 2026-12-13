import { goldenLabel } from "../support/Titles";
import { expect } from "bun:test";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { OperationDecidedBy, OperationRunStatus, OperationSkipReason } from "@agent-harness/core/operations/Run";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { SessionTurnState } from "@agent-harness/sessions/records/Turn";

import { defineManifest } from "../support/Manifest";
import { openTitleNodeHost } from "./AgentHost";
import { GOLDEN_TIMEOUT_MS, ask, configureSessionType, liveDescribe, liveTest, logUsage, openGoldenHost, settleRuns, verify } from "./Support";
import type { GoldenHost } from "./Support";

// G02 (plan section 2): title.generate on Bedrock. Structure only: run status, ids, events and stored fields, never the title text.
const TITLE = OPERATIONS["title.generate"].id;
const MESSAGE = "Say hello in one short sentence.";
const OWN_TITLE = "A title the person typed";

const base = { id: "G02", tier: "live", cost: "cents" } as const;
const turnEnded = { kind: AiAgentEventKind.TurnEnded, min: 1, where: { field: "state", value: AiTurnOutcome.Completed } } as const;

/** The manifest of the auto-title case (the file's own, which the runner reads). */
export const manifest = defineManifest({
  ...base,
  events: [turnEnded, { kind: AiAgentEventKind.OperationCompleted, min: 1 }],
  runs: [{ operation: TITLE, status: OperationRunStatus.Ok, min: 1 }],
});

const skippedManifest = defineManifest({
  ...base,
  events: [turnEnded, { kind: AiAgentEventKind.OperationSkipped, min: 1 }],
  runs: [{ operation: TITLE, status: OperationRunStatus.Skipped, skipReason: OperationSkipReason.Disabled, min: 1 }],
});

/** A session with one finished turn, on a type whose title aspect is set as given. */
async function oneTurn(golden: GoldenHost, enabled: boolean): Promise<string> {
  await configureSessionType(golden, enabled ? ["title"] : { title: { enabled: false } });
  const { session } = await golden.host.createSession({ caller: golden.caller });
  const turn = await ask(golden, session.id, MESSAGE);
  expect(turn.state).toBe(SessionTurnState.FinalAnswer);
  return session.id;
}

/** `nodeHost`: the agent runs the Title node itself (the session graph adds it only while the aspect is on, so a disabled run needs this). */
type Case = { readonly name: string; readonly run: (golden: GoldenHost) => Promise<string>; readonly nodeHost?: true };

async function autoTitle(golden: GoldenHost): Promise<string> {
  const sessionId = await oneTurn(golden, true);
  const [run] = await settleRuns(golden, sessionId, TITLE);
  expect(run?.status).toBe(OperationRunStatus.Ok);
  expect(run?.decidedBy).toBe(OperationDecidedBy.Executor);
  expect(run?.attempts.length).toBeGreaterThanOrEqual(1);
  const { session } = await golden.host.getSession({ caller: golden.caller, sessionId });
  expect(typeof session.title).toBe("string");
  expect(session.title?.trim()).not.toBe("");
  expect(session.titleRunId).toBe(run?.id ?? null);
  await verify(golden, [sessionId], manifest);
  return sessionId;
}

async function personRename(golden: GoldenHost): Promise<string> {
  const sessionId = await oneTurn(golden, true);
  const [first] = await settleRuns(golden, sessionId, TITLE);
  // the verifier reads the model's run first: a person's run has no attempt and no event of its own (the rename is not a model call)
  await verify(golden, [sessionId], manifest);
  const { run, result } = await golden.host.runSessionOperation({ caller: golden.caller, sessionId, operation: TITLE, input: { title: OWN_TITLE } });
  expect(result).toBeDefined();
  expect(run.decidedBy).toBe(OperationDecidedBy.Person);
  expect(run.supersedesRunId).toBe(first?.id ?? null);
  expect(run.attempts).toHaveLength(0);
  const { session } = await golden.host.getSession({ caller: golden.caller, sessionId });
  expect(session.title).toBe(OWN_TITLE);
  expect(session.titleRunId).toBe(run.id);
  return sessionId;
}

async function disabled(golden: GoldenHost): Promise<string> {
  const sessionId = await oneTurn(golden, false);
  const [run] = await settleRuns(golden, sessionId, TITLE);
  expect(run?.status).toBe(OperationRunStatus.Skipped);
  expect(run?.skipReason).toBe(OperationSkipReason.Disabled);
  expect(run?.attempts).toHaveLength(0);
  const { session } = await golden.host.getSession({ caller: golden.caller, sessionId });
  expect(session.title).toBeNull();
  await verify(golden, [sessionId], skippedManifest);
  return sessionId;
}

const CASES: readonly Case[] = [
  { name: "the title is set by a model after one turn", run: autoTitle },
  { name: "a person's rename supersedes the model's run", run: personRename },
  { name: "enabled false gives a skipped run with the disabled reason and no attempt", run: disabled, nodeHost: true },
];

liveDescribe(goldenLabel("G02"), () => {
  for (const one of CASES) {
    liveTest(
      one.name,
      async () => {
        const golden = one.nodeHost === true ? await openTitleNodeHost(base.id) : await openGoldenHost({ id: base.id });
        try {
          const sessionId = await one.run(golden);
          await logUsage(golden, base, one.name, [sessionId]);
        } finally {
          await golden.dispose();
        }
      },
      GOLDEN_TIMEOUT_MS,
    );
  }
});
