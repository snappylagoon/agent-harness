import { afterAll, expect, test } from "bun:test";
import { EventType } from "@agent-harness/event-bus";
import { SummaryTrigger, newSessionSummary } from "@agent-harness/sessions";
import type { MikroSessionUnitOfWork } from "@agent-harness/storage/orm/mikro/UnitOfWork";
import { seedSession, seedTurn } from "../db/support";
import { inLog, openTestStore } from "../event-bus/StoreSupport";

const store = await openTestStore();
afterAll(() => store.close());

async function world() {
  const uow = (await store.storage.unitOfWork()) as unknown as MikroSessionUnitOfWork;
  const { session, timeline } = await seedSession(uow);
  const turn = await seedTurn(uow, session, timeline, 1);
  await uow.commit();
  const head = await inLog(store.storage, (log) => log.head());
  const summary = newSessionSummary({
    sessionId: session.id, timelineId: timeline.id, throughTurnId: turn.id, revision: 1, trigger: SummaryTrigger.Cadence,
    content: "the talk", producedBy: "test", coveredTurnIds: [turn.id],
  });
  return { uow, head, summary };
}

test.each([true, false])("storing a checkpoint row publishes one session.summary_stored only when committed (commit=%s)", async (commit) => {
  const w = await world();
  await w.uow.summaries.add(w.summary);
  if (commit) await w.uow.commit(); else await w.uow.rollback();
  const events = await inLog(store.storage, (log) => log.read(w.head, 100));
  expect(events.map((event) => ({ type: event.type, data: event.data }))).toEqual(commit ? [{
    type: EventType.SessionSummaryStored,
    data: { session_id: w.summary.sessionId, timeline_id: w.summary.timelineId, summary_id: w.summary.id, revision: 1, tenant: "default", owner_id: "ann" },
  }] : []);
});
