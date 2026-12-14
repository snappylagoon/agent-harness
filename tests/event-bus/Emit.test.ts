import { afterEach, describe, expect, it } from "bun:test";
import { EventActorKind, EventType } from "../../packages/event-bus/src";
import { emitEvent, type EmitOptions } from "../../packages/storage/src/orm/mikro/repositories/Emit";
import type { MikroUnit } from "../../packages/storage/src/orm/mikro/Unit";
import type { MikroSessionUnitOfWork } from "../../packages/storage/src/orm/mikro/UnitOfWork";
import { inLog, openTestStore, type TestStore } from "./StoreSupport";

const stores: TestStore[] = [];

afterEach(async () => {
  for (const store of stores.splice(0)) await store.close();
});

/** Emits one event through `emitEvent` in a unit, commits, and returns the data of the stored event. */
async function emitted(data: Record<string, unknown>, options?: EmitOptions): Promise<Record<string, unknown>> {
  const store = await openTestStore();
  stores.push(store);
  const uow = (await store.storage.unitOfWork()) as unknown as MikroSessionUnitOfWork;
  const unit = (uow as unknown as { unit: MikroUnit }).unit;
  await emitEvent(unit, EventType.ApprovalAsked, "subject-1", data, options);
  await uow.commit();
  const [event] = await inLog(store.storage, (log) => log.read(0, 10));
  return event?.data as Record<string, unknown>;
}

describe("emitEvent", () => {
  it.each([
    ["no session_id, no options", {}, undefined, undefined],
    ["a session_id that does not exist, no options", { session_id: "nope" }, undefined, undefined],
    ["no session_id, explicit tenant", {}, { tenant: "t-1" }, "t-1"],
    ["a session_id that does not exist, explicit tenant", { session_id: "nope" }, { tenant: "t-1" }, "t-1"],
  ])("honours an explicit tenant and skips the session read: %s", async (_name, data, options, tenant) => {
    const stored = await emitted(data, options);
    expect(stored["tenant"]).toBe(tenant);
    expect(stored).not.toHaveProperty("owner_id");
  });

  it.each([
    [{ actor: { id: "p-1", kind: EventActorKind.Person } }, { actor_id: "p-1", actor_kind: "person" }],
    [{ tenant: "t-1" }, {}],
    [undefined, {}],
  ])("writes actor_id and actor_kind only when an actor is given: %j", async (options, expected) => {
    const stored = await emitted({ approval_id: "a-1" }, options);
    expect(stored["actor_id"]).toBe((expected as { actor_id?: string }).actor_id);
    expect(stored["actor_kind"]).toBe((expected as { actor_kind?: string }).actor_kind);
  });
});
