import { afterAll, describe, expect, test } from "bun:test";
import { AiRole, aiMessageFromText } from "@agent-harness/core/Messages";
import { EventType } from "@agent-harness/event-bus";
import { newSessionRequest, RequestEventKind, SessionRequestKind } from "@agent-harness/sessions";
import { seedSession } from "../db/support";
import { inLog, openTestStore } from "../event-bus/StoreSupport";

const store = await openTestStore();
afterAll(() => store.close());

async function world() {
  const uow = await store.storage.unitOfWork();
  const { session } = await seedSession(uow, { tenant: "acme" });
  const request = newSessionRequest({ sessionId: session.id, seq: 1, content: aiMessageFromText(AiRole.USER, "hi", { id: "q" }), authorId: "ann", kind: SessionRequestKind.Steer });
  await uow.requests.add(request);
  await uow.commit();
  const head = await inLog(store.storage, log => log.head());
  return { uow, session, request, head };
}
const after = (head: number) => inLog(store.storage, log => log.read(head, 100));

test("a queued steer emits turn_queue.changed with the session's tenant", async () => {
  const uow = await store.storage.unitOfWork();
  const { session } = await seedSession(uow, { tenant: "acme" });
  await uow.commit();
  const head = await inLog(store.storage, log => log.head());
  const writer = await store.storage.unitOfWork();
  const request = newSessionRequest({ sessionId: session.id, seq: 1, content: aiMessageFromText(AiRole.USER, "hi", { id: "q" }), authorId: "ann", kind: SessionRequestKind.Steer });
  await writer.requests.add(request);
  await writer.commit();
  const events = (await after(head)).filter(e => e.type === EventType.TurnQueueChanged);
  expect(events.map(e => e.subject)).toEqual([session.id]);
  expect(events[0]!.data).toEqual({ session_id: session.id, request_id: request.id, change: "queued", tenant: "acme", owner_id: "ann" });
});

describe("a queue change emits its change", () => {
  const rows = [
    { name: "withdraw", change: "withdrawn", run: async (w: Awaited<ReturnType<typeof world>>) => await w.uow.requests.move(w.request, RequestEventKind.Withdraw) },
    { name: "promote", change: "promoted", run: async (w: Awaited<ReturnType<typeof world>>) => await w.uow.requests.move(w.request, RequestEventKind.Apply) },
    { name: "take", change: "taken", run: async (w: Awaited<ReturnType<typeof world>>) => await w.uow.requests.move({ ...w.request, appliedToTurnId: "t1" }, RequestEventKind.Apply) },
    { name: "drop", change: "dropped", run: async (w: Awaited<ReturnType<typeof world>>) => await w.uow.requests.move(w.request, RequestEventKind.Drop) },
    { name: "move", change: "moved", run: async (w: Awaited<ReturnType<typeof world>>) => await w.uow.requests.resequence(w.request, [{ id: w.request.id, seq: 1 }]) },
    { name: "edit", change: "edited", run: async (w: Awaited<ReturnType<typeof world>>) => await w.uow.requests.saveWhileQueued({ ...w.request, content: aiMessageFromText(AiRole.USER, "edited", { id: "q" }) }) },
  ];
  test.each(rows)("$name", async (row) => {
    const w = await world();
    await row.run(w);
    await w.uow.commit();
    const events = (await after(w.head)).filter(e => e.type === EventType.TurnQueueChanged);
    expect(events.map(e => e.data["change"])).toEqual([row.change]);
  });

  test("a lost move emits nothing", async () => {
    const w = await world();
    await w.uow.requests.move(w.request, RequestEventKind.Withdraw);
    expect(await w.uow.requests.move({ ...w.request, state: w.request.state }, RequestEventKind.Withdraw)).toBe(false);
    await w.uow.commit();
    expect((await after(w.head)).filter(e => e.type === EventType.TurnQueueChanged).length).toBe(1);
  });
});
