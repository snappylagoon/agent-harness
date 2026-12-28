import { describe, expect, test } from "bun:test";

import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { SessionJournal, newJournalPolicy } from "@agent-harness/sessions/Journal";
import { START, fresh, seedSession, seedTurn } from "../db/support";
import { made, runEvent } from "./RunSupport";

const whole = { kind: "turn" } as const;
const RECORD = {
  summary: { content: "Ann asked about bun", producedBy: "test:m", throughMessageId: null },
  extraction: { through: whole, memories: [{ kind: "fact", text: "Ann uses bun", fromMessages: ["m1"], tags: [] }] },
};

async function world(memory = true) {
  const store = fresh();
  const { session, timeline } = await seedSession(store.uow, { ownerId: "ann", tenant: "acme" });
  const turn = await seedTurn(store.uow, session, timeline, 1, { lastEventAt: START });
  await store.uow.commit();
  const journal = new SessionJournal(store.uow, session, turn, newJournalPolicy({ timelineId: timeline.id, memory }), { maxBatchEvents: 1 });
  const record = async () => await journal.recordTurnSummary({ turnId: turn.id, ...RECORD });
  const row = async () => (await store.uow.summaries.turnSummariesFor([turn.id]))[0]!;
  const facts = async () => (await store.uow.memories.active(session.id)).map((fact) => fact.statement);
  const extractRun = async () => await journal.handle(runEvent({ session, timeline, turn }, OPERATIONS["memory.extract"].id, made.facts({ text: "Ann likes tests" })).event);
  return { journal, record, row, facts, extractRun };
}

describe("a recorded turn summary", () => {
  test("keeps the summary and the memories once", async () => {
    const w = await world();
    const first = await w.record();
    expect(first).toMatchObject({ summaryStored: true, memoryIds: [expect.any(String)] });
    expect(await w.record()).toEqual({ memoryIds: [], summaryStored: false });
    expect(await w.facts()).toEqual(["Ann uses bun"]);
    expect(await w.row()).toMatchObject({ content: "Ann asked about bun", extracted: whole, memoryIds: first.memoryIds });
  });

  test("with memory off keeps the summary only", async () => {
    const w = await world(false);
    expect(await w.record()).toEqual({ memoryIds: [], summaryStored: true });
    expect(await w.facts()).toEqual([]);
    expect((await w.row()).extracted).toBeNull();
  });

  test("adds no memories to a turn that memory.extract read", async () => {
    const w = await world();
    await w.extractRun();
    expect((await w.row()).extracted).toEqual(whole);
    expect((await w.record()).memoryIds).toEqual([]);
    expect(await w.facts()).toEqual(["Ann likes tests"]);
  });
});
