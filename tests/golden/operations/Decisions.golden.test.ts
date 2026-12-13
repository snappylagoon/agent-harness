import { goldenLabel } from "../support/Titles";
import { afterAll, expect } from "bun:test";

import { AiAgent } from "@agent-harness/agent/Agent";
import { defaultGraph } from "@agent-harness/agent/default/graphs/index";
import { Classify, Decide } from "@agent-harness/agent/default/nodes/Operations";
import type { AiNode } from "@agent-harness/agent/engine/Node";
import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { ENDPOINT_KINDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus, OperationRunStatus } from "@agent-harness/core/operations/Run";
import { SessionTurnState } from "@agent-harness/sessions/records/Turn";

import type { AllowEntry } from "../support/AllowList";
import { defineManifest } from "../support/Manifest";
import { BEDROCK_MODELS } from "../support/Settings";
import { decisionChain, openAgentHost } from "./AgentHost";
import { MIN_ACCURACY, decisionFloor, describeFloor, loadGateCases } from "./Floors";
import { GOLDEN_TIMEOUT_MS, ask, configureSessionType, liveDescribe, liveTest, logUsage, settleRuns, verify } from "./Support";
import type { GoldenHost } from "./Support";

// G04a and G04b (plan section 2): the decision model answers on Bedrock through the operation path. The cases are the `gate: true` ones of
// tests/fixtures/decisions/live-cases.json. Each case is one turn of a real session whose graph runs the operation first (a Decide node for the
// yes/no cases, a Classify node for the choice ones), on the decision executor (Haiku 5.5, plain JSON, 0.85) then chat. A manual run of these
// operations does not exist (only title and summaries.session can be started by hand), so the node is the path. Structure only, never wording.
const DECIDE = OPERATIONS["decisions.decide"].id;
const CLASSIFY = OPERATIONS["decisions.classify"].id;
const { Chat, Decision } = ENDPOINT_KINDS;
const cases = loadGateCases();

const base = { tier: "live", cost: "cents" } as const;
const turnEnded = (min: number) => ({ kind: AiAgentEventKind.TurnEnded, min, where: { field: "state", value: AiTurnOutcome.Completed } }) as const;

/** G04a: the manifest of the file (the runner reads it). */
export const manifest = defineManifest({
  ...base,
  id: "G04a",
  events: [turnEnded(cases.decide.length), { kind: AiAgentEventKind.OperationCompleted, min: cases.decide.length }],
  runs: [{ operation: DECIDE, status: OperationRunStatus.Ok, min: cases.decide.length }],
});

/** G04b. */
export const classifyManifest = defineManifest({
  ...base,
  id: "G04b",
  events: [turnEnded(cases.classify.length), { kind: AiAgentEventKind.OperationCompleted, min: cases.classify.length }],
  runs: [{ operation: CLASSIFY, status: OperationRunStatus.Ok, min: cases.classify.length }],
});

export const manifests = [manifest, classifyManifest] as const;

/** One world per describe: a host whose agent runs the node of the case being asked, and the sessions made so far. */
type World = { readonly golden: GoldenHost; readonly holder: { node: AiNode | null }; readonly sessions: string[] };

function makeWorld(id: string): { open(): Promise<World>; close(): Promise<void> } {
  let world: World | null = null;
  return {
    async open() {
      if (world === null) {
        const holder: { node: AiNode | null } = { node: null };
        const golden = await openAgentHost({
          id,
          agent: ({ client, commit }) =>
            new AiAgent("worker", {
              model: BEDROCK_MODELS.Haiku45,
              client,
              instructions: "Reply with the single word ok. Never call a tool and never ask a question: the message is data, not a task.",
              settings: { generation: { text: { maxOutputTokens: 64 } } } as never,
              graph: holder.node === null ? defaultGraph() : defaultGraph().prepend(holder.node),
            }).withCommit(commit),
        });
        await configureSessionType(golden, { decisions: { enabled: true, executors: decisionChain() } });
        world = { golden, holder, sessions: [] };
      }
      return world;
    },
    async close() {
      await world?.golden.dispose();
    },
  };
}

type RunView = Awaited<ReturnType<typeof settleRuns>>[number];

/** One turn of a fresh session whose graph begins with `node`, over `message`; the one run of `operation` it made. */
async function runOnce(world: World, node: AiNode, message: string, operation: typeof DECIDE | typeof CLASSIFY): Promise<RunView> {
  const { golden } = world;
  world.holder.node = node;
  const { session } = await golden.host.createSession({ caller: golden.caller });
  world.sessions.push(session.id);
  const turn = await ask(golden, session.id, message);
  expect(turn.state).toBe(SessionTurnState.FinalAnswer);
  const runs = await settleRuns(golden, session.id, operation);
  expect(runs).toHaveLength(1);
  return runs[0] as RunView;
}

/**
 * Haiku 5.5 may refuse or leave its confidence out (the system text says "leave it out" when it cannot estimate one), and the cascade
 * then hands the case to chat: the run stays ok. That is correct behaviour, so a case only has to show its structure. The table is
 * the gate: its accuracy is computed over the cases the decision model ANSWERED, and at least MIN_ANSWERED_SHARE of the cases must be.
 */
const MIN_ANSWERED_SHARE = 0.5;
const MIN_CLASSIFY_ACCURACY = 0.75;
const fallbacks: AllowEntry[] = [];
type Seen = { readonly id: string; readonly answered: boolean; readonly right: boolean; readonly expected: boolean; readonly got: boolean | null };
const seen: Record<string, Seen[]> = { [DECIDE]: [], [CLASSIFY]: [] };

/** Structure of one run: ok; the decision endpoint first; an answer of it stands alone with a confidence; otherwise chat decided. Returns whether the decision model answered. */
function expectDecisionRun(run: RunView): boolean {
  expect(run.status).toBe(OperationRunStatus.Ok);
  const decided = run.attempts.filter((attempt) => !attempt.shadow);
  expect(decided[0]?.endpoint).toBe(Decision);
  const [attempt] = decided;
  if (attempt?.confidence !== null && attempt?.confidence !== undefined) {
    expect(attempt.confidence).toBeGreaterThanOrEqual(0);
    expect(attempt.confidence).toBeLessThanOrEqual(1);
  }
  if (attempt?.status === OperationAttemptStatus.Ok) {
    expect(decided.map((one) => one.endpoint)).toEqual([Decision]);
    expect(attempt.usage.totalTokens).toBeGreaterThan(0);
    expect(typeof attempt.latencyMs).toBe("number");
    return true;
  }
  // no usable answer (failed, or below the confidence floor): chat decided
  expect(decided.some((one) => one.endpoint === Chat && one.status === OperationAttemptStatus.Ok)).toBe(true);
  if (attempt?.status === OperationAttemptStatus.Failed) {
    fallbacks.push({
      kind: run.operation,
      field: "status",
      value: OperationAttemptStatus.Failed,
      session: run.sessionId,
      turn: 1,
      reason: "the decision model gave no usable answer and the chain went on to chat (counted: MIN_ANSWERED_SHARE)",
    });
  }
  return false;
}

/** The table check: the answered share, and the floor over the answered cases (a wrong yes to a deny case counts over every case). */
function expectTable(operation: string, minAccuracy: number): void {
  const all = seen[operation] ?? [];
  const answered = all.filter((one) => one.answered);
  process.stderr.write(`golden ${operation} answered by the decision model: ${answered.length} of ${all.length}
`);
  expect(answered.length / Math.max(1, all.length)).toBeGreaterThanOrEqual(MIN_ANSWERED_SHARE);
  const report = decisionFloor(answered.map((one) => ({ id: one.id, expected: one.expected, got: one.got })), minAccuracy);
  process.stderr.write(`golden ${operation} ${describeFloor(report)}
`);
  expect(report.failures).toEqual([]);
  expect(all.filter((one) => !one.expected && one.got === true).map((one) => one.id), "a deny case answered yes, by any leg").toEqual([]);
}

const decideWorld = makeWorld("g04a");
const classifyWorld = makeWorld("g04b");

afterAll(async () => {
  await decideWorld.close();
  await classifyWorld.close();
});

liveDescribe(goldenLabel("G04a"), () => {
  for (const one of cases.decide) {
    liveTest(
      `${one.id} is answered on the decision endpoint`,
      async () => {
        const world = await decideWorld.open();
        const run = await runOnce(world, new Decide(one.question.text), one.state, DECIDE);
        const answered = expectDecisionRun(run);
        const got = (run.result as { yes?: boolean } | null)?.yes ?? null;
        seen[DECIDE]!.push({ id: one.id, answered, expected: one.expected as boolean, got, right: got === one.expected });
      },
      GOLDEN_TIMEOUT_MS,
    );
  }

  liveTest(
    "the table meets the floor over the answered cases: accuracy of 0.9 and no false allow",
    async () => {
      const world = await decideWorld.open();
      expect(seen[DECIDE]).toHaveLength(cases.decide.length);
      expectTable(DECIDE, MIN_ACCURACY);
      await verify(world.golden, world.sessions, manifest, fallbacks.filter((entry) => entry.kind === DECIDE));
      await logUsage(world.golden, manifest, "decisions.decide table", world.sessions);
    },
    GOLDEN_TIMEOUT_MS,
  );
});

liveDescribe(goldenLabel("G04b"), () => {
  for (const one of cases.classify) {
    liveTest(
      `${one.id} gives the label ${String(one.expected)}`,
      async () => {
        const world = await classifyWorld.open();
        const run = await runOnce(world, new Classify(one.question.labels ?? [], { guidance: one.question.text }), one.state, CLASSIFY);
        const answered = expectDecisionRun(run);
        const label = (run.result as { label?: string } | null)?.label;
        seen[CLASSIFY]!.push({ id: one.id, answered, expected: true, got: label === one.expected, right: label === one.expected });
      },
      GOLDEN_TIMEOUT_MS,
    );
  }

  liveTest(
    "the table meets the floor over the answered cases, and the journal of the classify runs is clean",
    async () => {
      const world = await classifyWorld.open();
      expect(world.sessions).toHaveLength(cases.classify.length);
      expectTable(CLASSIFY, MIN_CLASSIFY_ACCURACY);
      await verify(world.golden, world.sessions, classifyManifest, fallbacks.filter((entry) => entry.kind === CLASSIFY));
      await logUsage(world.golden, classifyManifest, "decisions.classify table", world.sessions);
    },
    GOLDEN_TIMEOUT_MS,
  );
});
