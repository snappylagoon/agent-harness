import { afterEach, expect, it } from "bun:test";

import { AiMessageAppendedEvent } from "@agent-harness/agent/events/Kinds";
import { CounterName, readCounters } from "@agent-harness/core/Counters";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { SessionJournal, newJournalPolicy } from "@agent-harness/sessions/Journal";
import { createStoredBus } from "@agent-harness/storage/StoredBus";
import { EventType } from "../../packages/event-bus/src";
import { event } from "../event-bus/BusContract";
import { openTestStore, type TestStore } from "../event-bus/StoreSupport";
import { seedSession, seedTurn } from "../db/support";

const EVENTS = 40;
const PUBLISHES = 6; // every 7th event (5) and the turn end (1)
const AT = new Date(Date.UTC(2026, 0, 1, 12, 0, 0));
const leases = (): number => readCounters()[CounterName.LeaseAcquisitions] ?? 0;

const stores: TestStore[] = [];
afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

/**
 * One scripted turn on real SQLite in a temp folder: 40 journal events and 6 bus publishes, no model, no network.
 * Returns the lease acquisitions of the turn (journal plus bus), counted after the turn is set up.
 * `grouped: false` sets batch size 1 and bus flushMs 0: one unit per event, as the journal and the bus worked before b4.
 */
async function acquisitionsOfTurn(grouped: boolean): Promise<number> {
  const store = await openTestStore();
  stores.push(store);
  const setup = await store.storage.unitOfWork();
  const { session, timeline } = await seedSession(setup);
  const turn = await seedTurn(setup, session, timeline, 1, { lastEventAt: AT });
  await setup.commit();
  const uow = await store.storage.unitOfWork();
  const journal = new SessionJournal(uow, session, turn, newJournalPolicy({ timelineId: timeline.id }), grouped ? {} : { maxBatchEvents: 1 });
  const bus = await createStoredBus(store.storage, { pollMs: 60_000, ...(grouped ? {} : { flushMs: 0 }) });
  try {
    const before = leases();
    for (let seq = 1; seq <= EVENTS; seq++) {
      await journal.commit(
        AiMessageAppendedEvent.schema.parse({
          id: `${turn.id}:${seq}`,
          agentId: "agent",
          turnId: turn.id,
          seq,
          at: AT,
          message: aiMessageFromText(AiRole.USER, `message ${seq}`, { id: `m${seq}` }),
          index: 0,
          producedBy: "request",
        }),
      );
      if (seq % 7 === 0) await bus.publish(event("test.progress"));
    }
    await journal.flush();
    await bus.publish(event(EventType.TurnEnded));
    return leases() - before;
  } finally {
    await journal.stopHeartbeat();
    await bus.close();
  }
}

it("a turn of 40 journal events takes a few lease acquisitions, not one per event", async () => {
  const perEvent = await acquisitionsOfTurn(false);
  const grouped = await acquisitionsOfTurn(true);
  // Before b4 (and with batch size 1 and bus flushMs 0, which this run uses for "before"): about one acquisition per event.
  expect(perEvent).toBeGreaterThanOrEqual(EVENTS);
  expect(grouped).toBeLessThanOrEqual(12);
  console.log(`lease acquisitions of one turn (${EVENTS} events, ${PUBLISHES} publishes): per event ${perEvent}, grouped ${grouped}`);
});
