import { describe, expect, test } from "bun:test";

import { boundedHistory } from "@agent-harness/agent/operations/History";
import { PROJECT_ORCHESTRATOR_TITLE } from "@agent-harness/core";
import { FIRST_SENTENCE } from "@agent-harness/core/operations/Title";
import { OPERATION_IDS, OPERATIONS } from "@agent-harness/core/operations/Names";
import type { OperationId } from "@agent-harness/core/operations/Names";
import { OperationAttemptStatus, OperationDecidedBy, OperationRunStatus, OperationTrigger, TURN_PURPOSE, operationPurpose } from "@agent-harness/core/operations/Run";
import { SessionJournal, newJournalPolicy } from "@agent-harness/sessions/Journal";
import { latestRunOf, operationHistoryOf, recordPersonRun } from "@agent-harness/sessions/OperationRuns";
import { START, fresh, seedSession, seedTurn } from "../db/support";
import { attemptOf, made, runEvent } from "./RunSupport";

const POLICY = { memory: true, summary: true, turnSummary: true, title: true } as const;

/** A real store with one session and one turn, and a journal of that turn that keeps every projection. */
async function world() {
  const store = fresh();
  const { session, timeline } = await seedSession(store.uow, { ownerId: "ann", tenant: "acme" });
  const turn = await seedTurn(store.uow, session, timeline, 1, { lastEventAt: START });
  await store.uow.commit();
  const journal = new SessionJournal(store.uow, session, turn, newJournalPolicy({ timelineId: timeline.id, ...POLICY }));
  return { ...store, session, timeline, turn, journal };
}

type World = Awaited<ReturnType<typeof world>>;

const id = (operation: OperationId): OperationId => OPERATIONS[operation].id;

describe("what each operation's run projects", () => {
  // the rows each projection writes, read back from the store; an operation with no table is the record itself
  const PROJECTIONS: readonly [OperationId, (w: World) => unknown, (w: World) => Promise<unknown>, unknown][] = [
    ["title.generate", () => made.title("Trip to Lisbon"), async (w) => (await w.uow.sessions.get(w.session.id))?.title, "Trip to Lisbon"],
    ["memory.extract", () => made.facts({ text: "Ann uses bun" }), async (w) => (await w.uow.memories.active(w.session.id)).map((m) => m.statement), ["Ann uses bun"]],
    ["summaries.turn", () => made.turnSummary("Ann asked about bun"), async (w) => (await w.uow.summaries.turnSummary(w.turn.id, w.timeline.id))?.content, "Ann asked about bun"],
    ["summaries.session", () => made.summary("the gist", []), async (w) => (await w.uow.summaries.latest(w.session.id, w.timeline.id))?.content, "the gist"],
    ["memory.recall", () => ({ ids: ["m1"] }), async () => null, null],
    ["memory.resolve", () => ({ same: ["m1"], updates: [], contradicts: [] }), async () => null, null],
    ["decisions.decide", () => ({ yes: true, reason: "r" }), async () => null, null],
    ["decisions.classify", () => ({ label: "billing", reason: "r" }), async () => null, null],
    ["permission.check", () => ({ allow: true }), async () => null, null],
    ["catalogue.select", () => ({ skills: ["x"], tools: [], reason: "r" }), async () => null, null],
  ];

  test("the table lists every operation once", () => {
    expect(PROJECTIONS.map(([operation]) => operation).sort()).toEqual([...OPERATION_IDS].sort());
  });

  test.each(PROJECTIONS)("%s", async (operation, result, read, expected) => {
    const w = await world();
    const sent = runEvent(w, id(operation), result(w));
    await w.journal.handle(sent.event);
    expect(await read(w)).toEqual(expected as never);
    // the run itself is kept whatever the operation projects, with its result
    const [kept] = await w.uow.operationRuns.list({ sessionId: w.session.id, operation: id(operation), limit: 5 });
    expect(kept).toMatchObject({ id: sent.run.id, status: OperationRunStatus.Ok, aspect: OPERATIONS[operation].aspect });
    expect(kept?.result).toEqual(sent.run.result as never);
  });

  test.each([
    ["failed", OperationRunStatus.Failed],
    ["skipped", OperationRunStatus.Skipped],
  ] as const)("a run that %s projects nothing and is kept", async (_name, status) => {
    const w = await world();
    const sent = runEvent(w, id("title.generate"), null, { status, attempts: () => [] });
    await w.journal.handle(sent.event);
    expect((await w.uow.sessions.get(w.session.id))?.title).toBeNull();
    expect((await w.uow.operationRuns.get(sent.run.id))?.status).toBe(status);
  });
});

describe("the title and who may replace it", () => {
  // the title the session holds, the run that set it, and a new model run: whether the new title stands
  test.each([
    ["an untitled session takes the model's", null, "Model title"],
    ["a title the first sentence made is replaced", "first", "Model title"],
    ["a title another model run made stands", "model", "Old title"],
    ["a person's rename stands", "person", "Old title"],
    ["the Orchestrator's placeholder, set by no run, is replaced", "placeholder", "Model title"],
  ] as const)("%s", async (_name, setBy, expected) => {
    const w = await world();
    if (setBy === "placeholder") {
      await w.uow.sessions.setTitle(w.session.id, PROJECT_ORCHESTRATOR_TITLE, null);
    } else if (setBy !== null) {
      const earlier =
        setBy === "person"
          ? await recordPersonRun(w.uow, { tenant: "acme", sessionId: w.session.id, timelineId: w.timeline.id, operation: id("title.generate"), result: { text: "Old title", address: OperationDecidedBy.Person }, at: START })
          : runEvent(w, id("title.generate"), made.title("Old title", setBy === "first" ? FIRST_SENTENCE : "ollama:m")).run;
      if (setBy !== "person") {
        await w.uow.operationRuns.insertRun(earlier, []);
      }
      await w.uow.sessions.setTitle(w.session.id, "Old title", earlier.id);
    }
    await w.journal.handle(runEvent(w, id("title.generate"), made.title("Model title")).event);
    expect((await w.uow.sessions.get(w.session.id))?.title).toBe(expected);
  });

  test("a manual run replaces even a person's rename, and the session names the run", async () => {
    const w = await world();
    const rename = await recordPersonRun(w.uow, { tenant: "acme", sessionId: w.session.id, timelineId: w.timeline.id, operation: id("title.generate"), result: { text: "Mine", address: OperationDecidedBy.Person }, at: START });
    await w.uow.sessions.setTitle(w.session.id, "Mine", rename.id);
    const asked = runEvent(w, id("title.generate"), made.title("Automatic"), { trigger: OperationTrigger.Manual });
    await w.journal.handle(asked.event);
    expect(await w.uow.sessions.get(w.session.id)).toMatchObject({ title: "Automatic", titleRunId: asked.run.id });
  });
});

describe("a person's action is a run", () => {
  test("it has the person as decider, no attempt, and supersedes the run it replaces", async () => {
    const w = await world();
    const first = await recordPersonRun(w.uow, { tenant: "acme", sessionId: w.session.id, timelineId: w.timeline.id, operation: id("title.generate"), result: { text: "One", address: OperationDecidedBy.Person }, at: START });
    const second = await recordPersonRun(w.uow, { tenant: "acme", sessionId: w.session.id, timelineId: w.timeline.id, operation: id("title.generate"), result: { text: "Two", address: OperationDecidedBy.Person }, supersedesRunId: first.id, at: START });
    expect(second).toMatchObject({ decidedBy: OperationDecidedBy.Person, status: OperationRunStatus.Ok, supersedesRunId: first.id, trigger: OperationTrigger.Manual });
    expect(await w.uow.operationRuns.attemptsFor(second.id)).toEqual([]);
    expect((await latestRunOf(w.uow, w.session.id, id("title.generate")))?.id).toBe(second.id);
  });
});

describe("the usage ledger", () => {
  test("every attempt writes one row, whatever its status, priced to the operation's purpose", async () => {
    const w = await world();
    const sent = runEvent(w, id("memory.resolve"), { same: [], updates: [], contradicts: [] }, {
      attempts: (runId) => [attemptOf(runId, 1, { status: OperationAttemptStatus.LowConfidence }), attemptOf(runId, 2, { usage: { prompt_tokens: 30, completion_tokens: 6, total_tokens: 36, prompt_tokens_details: { cached_tokens: 10 } } })],
    });
    await w.journal.handle(sent.event);
    const rows = [...(await w.uow.usage.callsOfTurns([w.turn.id]))].sort((a, b) => a.step - b.step);
    expect(rows.map((row) => [row.purpose, row.step, row.messageId])).toEqual([
      [id("memory.resolve"), 1, `${sent.run.id}:1`],
      [id("memory.resolve"), 2, `${sent.run.id}:2`],
    ]);
    // `prompt_tokens` is the whole prompt: the cache's share is taken out of the input
    expect(rows[1]).toMatchObject({ inputTokens: 20, cacheReadTokens: 10, outputTokens: 6 });
  });

  test.each(OPERATION_IDS.map((operation) => [operation] as const))("%s is recorded under its own id, never under `turn`", async (operation) => {
    const w = await world();
    await w.journal.handle(runEvent(w, operation, null, { status: OperationRunStatus.Failed }).event);
    const [row] = await w.uow.usage.callsOfTurns([w.turn.id]);
    expect(row?.purpose).toBe(operationPurpose(operation));
    expect(row?.purpose).not.toBe(TURN_PURPOSE);
  });

  test("a run delivered twice writes its rows once", async () => {
    const w = await world();
    const sent = runEvent(w, id("title.generate"), made.title("T"));
    await w.journal.recordRun(sent.run, sent.attempts, START);
    await w.journal.recordRun(sent.run, sent.attempts, START);
    expect(await w.uow.usage.callsOfTurns([w.turn.id])).toHaveLength(1);
  });
});

describe("the history a run reads", () => {
  test("the reader gives the session's recent runs of the operation, newest first, at most the limit", async () => {
    const w = await world();
    for (const [index, text] of ["one", "two", "three"].entries()) {
      const sent = runEvent(w, id("title.generate"), made.title(text));
      await w.uow.operationRuns.insertRun({ ...sent.run, startedAt: new Date(START.getTime() + index * 1000) }, []);
    }
    const items = await operationHistoryOf(w.uow).recent({ operation: id("title.generate"), sessionId: w.session.id, timelineId: w.timeline.id, limit: 2 });
    expect(items.map((item) => [item.kind, item.text])).toEqual([["title", "three"], ["title", "two"]]);
  });

  test("an operation that reads no history, and a run that made nothing, give none", async () => {
    const w = await world();
    await w.uow.operationRuns.insertRun(runEvent(w, id("decisions.decide"), { yes: true }).run, []);
    await w.uow.operationRuns.insertRun(runEvent(w, id("title.generate"), null, { status: OperationRunStatus.Failed }).run, []);
    const read = (operation: OperationId) => operationHistoryOf(w.uow).recent({ operation, sessionId: w.session.id, timelineId: w.timeline.id, limit: 5 });
    expect(await read(id("decisions.decide"))).toEqual([]);
    expect(await read(id("title.generate"))).toEqual([]);
  });

  test("what the run is handed is bounded in count, in each item and in total", () => {
    const items = Array.from({ length: 30 }, (_, index) => ({ kind: "fact", text: `${index}`.padEnd(900, "x") }));
    const bounded = boundedHistory(items, { maxItems: 5, maxItemChars: 100, maxTotalChars: 350 });
    expect(bounded).toHaveLength(3);
    expect(bounded.every((item) => item.text.length <= 100)).toBe(true);
    expect(bounded[0]?.text.startsWith("0")).toBe(true);
  });
});
