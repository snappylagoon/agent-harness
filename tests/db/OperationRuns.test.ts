import { describe, expect, test } from "bun:test";

import { ASPECT_IDS, operationsOfAspect } from "@agent-harness/core/operations/Names";
import { OperationDecidedBy, OperationRunStatus, OperationTrigger, newRunId } from "@agent-harness/core/operations/Run";
import { newSessionOperationAttempt, newSessionOperationRun } from "@agent-harness/sessions/records/index";
import type { SessionOperationRun } from "@agent-harness/sessions/records/index";
import { START, fresh, seedSession, seedTurn } from "./support";

const [TITLE_ASPECT, MEMORY_ASPECT] = ASPECT_IDS;
const TITLE_OPERATION = operationsOfAspect(TITLE_ASPECT)[0]!;
const EXTRACT = operationsOfAspect(MEMORY_ASPECT)[0]!;
const RECALL = operationsOfAspect(MEMORY_ASPECT)[1]!;

const at = (seconds: number): Date => new Date(START.getTime() + seconds * 1000);

async function world() {
  const made = fresh();
  const { session, timeline } = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  const turn = await seedTurn(made.uow, session, timeline, 1, { lastEventAt: START });
  await made.uow.commit();
  const run = (init: Partial<SessionOperationRun> = {}): SessionOperationRun =>
    newSessionOperationRun({
      id: newRunId(),
      tenant: "acme",
      sessionId: session.id,
      timelineId: timeline.id,
      aspect: TITLE_ASPECT,
      operation: TITLE_OPERATION,
      trigger: OperationTrigger.Afterwards,
      status: OperationRunStatus.Ok,
      settingsDigest: "s",
      inputDigest: "i",
      startedAt: at(0),
      ...init,
    });
  return { ...made, session, timeline, turn, run };
}

describe("the run record", () => {
  test("a run is stored with its result, refs and attempts, and read back as written", async () => {
    const { uow, run } = await world();
    const one = run({ result: { title: "Lisbon" }, refs: { memoryIds: ["m1"] }, finishedAt: at(2) });
    const attempts = [
      newSessionOperationAttempt({
        runId: one.id,
        n: 1,
        endpoint: "chat",
        model: "m1",
        status: "low_confidence",
        confidence: 0.4,
        usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 },
      }),
      newSessionOperationAttempt({
        runId: one.id,
        n: 2,
        endpoint: "chat",
        model: "m2",
        provider: "bedrock-eu",
        status: "ok",
        latencyMs: 120,
        generationId: "gen-1",
        usage: { prompt_tokens: 20, completion_tokens: 4, total_tokens: 24, cost: 0.001, prompt_tokens_details: { cached_tokens: 5 } },
      }),
    ];
    expect(await uow.operationRuns.insertRun(one, attempts)).toBe(true);
    expect(await uow.operationRuns.insertRun(one, attempts)).toBe(false);
    expect(await uow.operationRuns.get(one.id)).toEqual(one);
    expect(await uow.operationRuns.attemptsFor(one.id)).toEqual(attempts);
    expect(await uow.operationRuns.get("run_missing")).toBeNull();
  });

  test("a person's action is a run with no attempt", async () => {
    const { uow, run } = await world();
    const one = run({ decidedBy: OperationDecidedBy.Person, trigger: OperationTrigger.Manual });
    await uow.operationRuns.insertRun(one, []);
    expect((await uow.operationRuns.get(one.id))?.decidedBy).toBe(OperationDecidedBy.Person);
    expect(await uow.operationRuns.attemptsFor(one.id)).toEqual([]);
  });

  test("list and recent give the newest first and narrow by each filter", async () => {
    const { uow, session, turn, run } = await world();
    const a = run({ startedAt: at(1), turnId: turn.id });
    const b = run({ startedAt: at(2), aspect: MEMORY_ASPECT, operation: EXTRACT, status: OperationRunStatus.Failed });
    const c = run({ startedAt: at(3), aspect: MEMORY_ASPECT, operation: RECALL });
    const other = run({ startedAt: at(4), sessionId: "elsewhere" });
    for (const one of [a, b, c, other]) {
      await uow.operationRuns.insertRun(one, []);
    }
    const ids = async (query: object) => (await uow.operationRuns.list({ sessionId: session.id, limit: 10, ...query })).map((one) => one.id);
    expect(await ids({})).toEqual([c.id, b.id, a.id]);
    const cases: [object, string[]][] = [
      [{ aspect: MEMORY_ASPECT }, [c.id, b.id]],
      [{ operation: EXTRACT }, [b.id]],
      [{ status: OperationRunStatus.Failed }, [b.id]],
      [{ turnId: turn.id }, [a.id]],
      [{ before: at(3) }, [b.id, a.id]],
      [{ limit: 1 }, [c.id]],
    ];
    for (const [query, expected] of cases) {
      expect(await ids(query)).toEqual(expected);
    }
    expect((await uow.operationRuns.recent({ sessionId: session.id, aspect: MEMORY_ASPECT, limit: 1 })).map((one) => one.id)).toEqual([c.id]);
  });

  test("the attempts of an operation since a time, across sessions", async () => {
    const { uow, run } = await world();
    const old = run({ startedAt: at(1), operation: EXTRACT, aspect: MEMORY_ASPECT });
    const recent = run({ startedAt: at(5), operation: EXTRACT, aspect: MEMORY_ASPECT });
    const unrelated = run({ startedAt: at(6), operation: RECALL, aspect: MEMORY_ASPECT });
    for (const one of [old, recent, unrelated]) {
      await uow.operationRuns.insertRun(one, [newSessionOperationAttempt({ runId: one.id, n: 1, endpoint: "chat", model: "m", status: "shadow", shadow: true })]);
    }
    const found = await uow.operationRuns.listAttempts({ operation: EXTRACT, since: at(3) });
    expect(found.map((attempt) => [attempt.runId, attempt.shadow])).toEqual([[recent.id, true]]);
  });

  test("features and the calibration round-trip, and a purge nulls old features and keeps the rows", async () => {
    const { uow, run } = await world();
    const features = { kind: "choice", labels: ["allow", "ask"], text: "rm -rf" };
    const old = run({ startedAt: at(1) });
    const recent = run({ startedAt: at(9) });
    for (const one of [old, recent]) {
      await uow.operationRuns.insertRun(one, [newSessionOperationAttempt({ runId: one.id, n: 1, endpoint: "decision", model: "m", status: "shadow", shadow: true, features, calibration: "v1" })]);
    }
    expect((await uow.operationRuns.attemptsFor(old.id))[0]).toMatchObject({ features, calibration: "v1" });
    expect(await uow.operationRuns.purgeOperationFeatures(at(5))).toBe(1);
    expect((await uow.operationRuns.attemptsFor(old.id))[0]).toMatchObject({ features: null, calibration: "v1" });
    expect((await uow.operationRuns.attemptsFor(recent.id))[0]?.features).toEqual(features);
  });

  test("agreement, calibration and latency and cost read the shadow attempts against the decided answer", async () => {
    const { uow, run } = await world();
    const rows: [unknown, unknown, number | null][] = [
      [true, true, 0.95],
      [true, false, 0.85],
      [false, false, 0.15],
      [undefined, true, null],
    ];
    for (const [shadow, decided, confidence] of rows) {
      const one = run({ operation: EXTRACT, aspect: MEMORY_ASPECT, result: decided });
      await uow.operationRuns.insertRun(one, [
        newSessionOperationAttempt({ runId: one.id, n: 1, endpoint: "decision", model: "s", status: "shadow", shadow: true, confidence, latencyMs: 10, usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, cost: 0.5 }, features: shadow === undefined ? null : { answer: shadow } }),
        newSessionOperationAttempt({ runId: one.id, n: 2, endpoint: "chat", model: "c", status: "ok" }),
      ]);
    }
    expect(await uow.operationRuns.agreement({ operation: EXTRACT, shadowModel: "s" })).toEqual({ agree: 2, disagree: 1, abstain: 1, rate: 2 / 3 });
    const bins = await uow.operationRuns.calibration({ operation: EXTRACT, model: "s", bins: 2 });
    expect(bins.map((bin) => [bin.n, bin.agreementRate])).toEqual([[1, 1], [2, 0.5]]);
    expect(await uow.operationRuns.latencyAndCost({ operation: EXTRACT, model: "s" })).toEqual({ n: 4, p50: 10, p95: 10, cost: 2 });
  });

  test("a deleted session takes its runs and attempts with it", async () => {
    const { uow, session, run } = await world();
    const one = run();
    await uow.operationRuns.insertRun(one, [newSessionOperationAttempt({ runId: one.id, n: 1, endpoint: "chat", model: "m", status: "ok" })]);
    await uow.sessions.delete(session.id);
    expect(await uow.operationRuns.get(one.id)).toBeNull();
    expect(await uow.operationRuns.attemptsFor(one.id)).toEqual([]);
  });
});

describe("a session's title run", () => {
  test("setTitle stores the title and the run that set it, and null clears them", async () => {
    const { uow, session } = await world();
    await uow.sessions.setTitle(session.id, "Lisbon", "run_1");
    expect(await uow.sessions.get(session.id)).toMatchObject({ title: "Lisbon", titleRunId: "run_1" });
    await uow.sessions.setTitle(session.id, null, null);
    expect(await uow.sessions.get(session.id)).toMatchObject({ title: null, titleRunId: null });
  });
});
