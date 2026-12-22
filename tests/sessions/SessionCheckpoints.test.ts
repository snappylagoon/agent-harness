import { describe, expect, test } from "bun:test";

import { AiSummarizedExtension } from "@agent-harness/agent/records/Messages";
import { aiMessageExtensions } from "@agent-harness/core";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { SessionSummaryOptionsSchema } from "@agent-harness/core/operations/Options";
import { SummaryTrigger, newSessionSummary } from "@agent-harness/sessions/records/index";
import {
  CheckpointDecisionKind,
  CheckpointEventKind,
  CheckpointJobKind,
  CheckpointJobs,
  CheckpointOutcomeKind,
  CheckpointReason,
  IDLE_CHECKPOINT_JOB,
  afterTurnClosedCheckpoint,
  decideCheckpoint,
  reduceCheckpointJob,
  runCheckpointJob,
} from "@agent-harness/sessions/services/SessionCheckpoints";
import { generate } from "@agent-harness/sessions/services/SessionGeneration";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import type { SessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { sourceOf } from "./ServicesCSupport";

const ann = AiCallerSchema.parse({ id: "ann" });
const SUMMARY = answer('{"summary": "the new talk", "left_out": ""}');

const state = (over: Partial<Parameters<typeof decideCheckpoint>[0]> = {}) => ({ uncoveredTurns: 1, uncoveredMessages: 2, uncoveredTokens: 100, running: false, idle: true, ...over });

describe("decideCheckpoint", () => {
  test.each([
    ["no option set", state(), {}, CheckpointDecisionKind.Skip, CheckpointReason.NoOption],
    ["nothing uncovered", state({ uncoveredTurns: 0 }), { every_turns: 1 }, CheckpointDecisionKind.Skip, CheckpointReason.NothingUncovered],
    ["a job is running", state({ running: true }), { every_turns: 1 }, CheckpointDecisionKind.Skip, CheckpointReason.JobRunning],
    ["a turn is in flight", state({ idle: false }), { every_turns: 1 }, CheckpointDecisionKind.Skip, CheckpointReason.NotIdle],
    ["turns below", state({ uncoveredTurns: 2 }), { every_turns: 3 }, CheckpointDecisionKind.Skip, CheckpointReason.BelowThreshold],
    ["turns at", state({ uncoveredTurns: 3 }), { every_turns: 3 }, CheckpointDecisionKind.Start, CheckpointReason.EveryTurns],
    ["turns above", state({ uncoveredTurns: 4 }), { every_turns: 3 }, CheckpointDecisionKind.Start, CheckpointReason.EveryTurns],
    ["messages below", state({ uncoveredMessages: 9 }), { every_messages: 10 }, CheckpointDecisionKind.Skip, CheckpointReason.BelowThreshold],
    ["messages at", state({ uncoveredMessages: 10 }), { every_messages: 10 }, CheckpointDecisionKind.Start, CheckpointReason.EveryMessages],
    ["tokens below", state({ uncoveredTokens: 499 }), { every_tokens: 500 }, CheckpointDecisionKind.Skip, CheckpointReason.BelowThreshold],
    ["tokens above", state({ uncoveredTokens: 900 }), { every_tokens: 500 }, CheckpointDecisionKind.Start, CheckpointReason.EveryTokens],
    ["any set counter reaches", state({ uncoveredTurns: 1, uncoveredTokens: 900 }), { every_turns: 5, every_tokens: 500 }, CheckpointDecisionKind.Start, CheckpointReason.EveryTokens],
  ] as const)("%s", (_name, given, options, kind, reason) => {
    expect(decideCheckpoint(given, options)).toEqual({ kind, reason });
  });
});

describe("the checkpoint job reducer", () => {
  const running = { kind: CheckpointJobKind.Running, headId: "t1" } as const;
  test.each([
    ["start from idle", IDLE_CHECKPOINT_JOB, { kind: CheckpointEventKind.Started, headId: "t1" }, running],
    ["a second start is a duplicate", running, { kind: CheckpointEventKind.Started, headId: "t2" }, running],
    ["stored ends it", running, { kind: CheckpointEventKind.Stored, headId: "t1" }, IDLE_CHECKPOINT_JOB],
    ["dropped ends it", running, { kind: CheckpointEventKind.Dropped, headId: "t1" }, IDLE_CHECKPOINT_JOB],
    ["failed ends it", running, { kind: CheckpointEventKind.Failed, headId: "t1" }, IDLE_CHECKPOINT_JOB],
    ["a result for another head is stale", running, { kind: CheckpointEventKind.Stored, headId: "t0" }, running],
    ["a result while idle is a duplicate", IDLE_CHECKPOINT_JOB, { kind: CheckpointEventKind.Stored, headId: "t1" }, IDLE_CHECKPOINT_JOB],
    ["cancel ends it", running, { kind: CheckpointEventKind.Cancelled }, IDLE_CHECKPOINT_JOB],
  ] as const)("%s", (_name, from, event, to) => {
    expect(reduceCheckpointJob(from, event)).toEqual(to);
  });
});

describe("the cadence options", () => {
  test.each([["every_turns", 3], ["every_messages", 10], ["every_tokens", 4000]] as const)("%s takes a positive integer", (key, value) => {
    expect(SessionSummaryOptionsSchema.parse({ [key]: value })).toEqual({ [key]: value });
    expect(SessionSummaryOptionsSchema.safeParse({ [key]: 0 }).success).toBe(false);
  });
});

async function world(...script: ReturnType<typeof answer>[]) {
  const made = fresh();
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();
  const model = new ScriptedGenerator(answer("one"), answer("two"), answer("three"), ...script);
  const starts: string[] = [];
  const env = createSessionEnv({ uow: made.uow, clock: made.clock, agents: sourceOf(model, { clock: made.clock }), heartbeatSeconds: 0, startCheckpoint: (input) => starts.push(input.sessionId) });
  for (const text of ["a", "b", "c"]) {
    await generate(env, { caller: ann, sessionId: seeded.session.id, message: text });
  }
  const turns = await made.uow.turns.onTimeline(seeded.timeline.id);
  return { ...made, ...seeded, env, model, starts, turns, jobs: new CheckpointJobs() };
}

type W = Awaited<ReturnType<typeof world>>;
const rowsOf = (w: W) => w.uow.summaries.revisions(w.session.id, w.timeline.id);
const unit = (env: SessionEnv) => async <T>(work: (env: SessionEnv) => Promise<T>): Promise<T> => await work(env);

describe("runCheckpointJob", () => {
  test("a stale head drops the result and writes no row", async () => {
    const w = await world(SUMMARY, answer("four"));
    let moved = false;
    const inUnit = async <T>(work: (env: SessionEnv) => Promise<T>): Promise<T> => {
      if (w.model.calls >= 4 && !moved) {
        moved = true;
        await generate(w.env, { caller: ann, sessionId: w.session.id, message: "d" });
      }
      return await work(w.env);
    };
    const outcome = await runCheckpointJob(inUnit, { caller: ann, sessionId: w.session.id, jobs: w.jobs });
    expect(outcome.kind).toBe(CheckpointOutcomeKind.Dropped);
    expect(await rowsOf(w)).toHaveLength(0);
  });

  test("a result stored chains the previous summary, writes one row and journals no summary message", async () => {
    const w = await world(SUMMARY);
    await w.uow.summaries.add(
      newSessionSummary({
        sessionId: w.session.id,
        timelineId: w.timeline.id,
        throughTurnId: w.turns[1]!.id,
        revision: 1,
        trigger: SummaryTrigger.Cadence,
        content: "the old talk",
        producedBy: "test",
        coveredTurnIds: [w.turns[0]!.id, w.turns[1]!.id],
      }),
    );
    const outcome = await runCheckpointJob(unit(w.env), { caller: ann, sessionId: w.session.id, jobs: w.jobs });
    expect(outcome.kind).toBe(CheckpointOutcomeKind.Stored);
    const rows = await rowsOf(w);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ revision: 2, trigger: SummaryTrigger.Cadence, content: "the new talk", throughTurnId: w.turns[2]!.id });
    expect(rows[0]!.coveredTurnIds).toEqual(w.turns.map((turn) => turn.id));
    expect(JSON.stringify(w.model.requests.at(-1))).toContain("<previous_summary>");
    const held = await w.uow.messages.ofTurns(w.turns.map((turn) => turn.id));
    expect(held.flatMap((row) => aiMessageExtensions(row.message, AiSummarizedExtension))).toHaveLength(0);
    expect(w.jobs.running(CheckpointJobs.keyOf(w.session.id, w.timeline.id))).toBe(false);
  });

  test("a failure is returned, not thrown, and leaves the job idle", async () => {
    const w = await world();
    const broken = async <T>(_work: (env: SessionEnv) => Promise<T>): Promise<T> => {
      throw new Error("the database went away");
    };
    const outcome = await runCheckpointJob(broken, { caller: ann, sessionId: w.session.id, jobs: w.jobs });
    expect(outcome).toEqual({ kind: CheckpointOutcomeKind.Failed, message: "the database went away" });
    expect(await rowsOf(w)).toHaveLength(0);
  });
});

describe("at the end of a turn", () => {
  test("an unset option starts no job", async () => {
    const w = await world();
    await afterTurnClosedCheckpoint(w.env, w.session.id, w.turns[2]!.request);
    expect(w.starts).toEqual([]);
  });
});
