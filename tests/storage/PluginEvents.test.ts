import { describe, expect, test } from "bun:test";

import { AiErrorCode, PLUGIN_EVENT_REDACTED, PluginChangeOp } from "@agent-harness/core";
import { pluginDataEventType } from "@agent-harness/event-bus";
import type { PluginDataKey } from "@agent-harness/sessions/repositories/index";
import { onEventsCommitted } from "@agent-harness/storage";
import { fresh } from "../db/support";

// The change events of the plugin document tier (docs/PLUGIN_DATA.md, "Change events"): one behaviour each, on the store the tests run on.

const KEY: PluginDataKey = { tenant: "t1", plugin: "notes", collection: "note", scopeKind: "user", scopeId: "u1" };
const COLLECTION = { tenant: "t1", plugin: "notes", collection: "note" };
type Uow = ReturnType<typeof fresh>["uow"];
const busOf = (uow: Uow) => (uow as unknown as { eventLog: { read(after: number, limit: number): Promise<{ type: string; data: Record<string, unknown> }[]> } }).eventLog;

describe("the change event of a write", () => {
  const cases: readonly [string, PluginChangeOp, (uow: Uow) => Promise<unknown>, object][] = [
    ["create", PluginChangeOp.Create, (uow) => uow.pluginData.create(KEY, "a", { n: 1 }), { before: null, after: { n: 1 }, changed: ["n"], version: 1 }],
    ["update", PluginChangeOp.Update, (uow) => uow.pluginData.update(KEY, "a", { n: 2, m: 1 }, 1), { before: { n: 1 }, after: { n: 2, m: 1 }, changed: ["m", "n"], version: 2 }],
    ["delete", PluginChangeOp.Delete, (uow) => uow.pluginData.delete(KEY, "a"), { before: { n: 1 }, after: null, changed: ["n"], version: 2 }],
    ["upsert", PluginChangeOp.Update, (uow) => uow.pluginData.upsert(KEY, "a", { n: 5 }), { before: { n: 1 }, after: { n: 5 }, changed: ["n"], version: 2 }],
  ];
  test.each(cases)("%s: the row and the event commit together, with the wake", async (_name, op, write, expected) => {
    const { uow } = fresh();
    if (op !== PluginChangeOp.Create) {
      await uow.pluginData.create(KEY, "a", { n: 1 });
    }
    await write(uow);
    await uow.commit();
    const events = await uow.pluginData.events(COLLECTION, 0, 10);
    const last = events[events.length - 1]!;
    expect(last).toMatchObject({ plugin: "notes", collection: "note", recordId: "a", op, scopeKind: "user", scopeId: "u1", schemaVersion: 1, depth: 0, causedBy: null, correlationId: null, ...expected });
    expect(last.id).toHaveLength(36);
    expect(events.map((event) => event.seq)).toEqual([...events.map((event) => event.seq)].sort((a, b) => a - b));
    const wakes = await busOf(uow).read(0, 10);
    expect(wakes[wakes.length - 1]).toMatchObject({ type: pluginDataEventType("notes", "note", op), data: { tenant: "t1", plugin: "notes", collection: "note", seq: last.seq, scope_kind: "user", scope_id: "u1" } });
  });

  test("a secret field is redacted, its name stays in changed", async () => {
    const { uow } = fresh();
    await uow.pluginData.create(KEY, "a", { title: "x", token: "s1" }, { secretFields: ["token"], correlationId: "c1", depth: 2, causedBy: { by: "r" } });
    await uow.pluginData.update(KEY, "a", { title: "x", token: "s2" }, 1, { secretFields: ["token"] });
    const [created, updated] = await uow.pluginData.events(COLLECTION, 0, 10);
    expect(created).toMatchObject({ after: { title: "x", token: PLUGIN_EVENT_REDACTED }, correlationId: "c1", depth: 2, causedBy: { by: "r" } });
    expect(updated).toMatchObject({ before: { token: PLUGIN_EVENT_REDACTED }, after: { token: PLUGIN_EVENT_REDACTED }, changed: ["token"] });
  });

  test("a payload over the cap keeps ids and changed, not the values", async () => {
    const { uow } = fresh();
    await uow.pluginData.create(KEY, "a", { body: "x".repeat(100) }, { maxPayloadBytes: 50 });
    expect((await uow.pluginData.events(COLLECTION, 0, 10))[0]).toMatchObject({ recordId: "a", before: null, after: null, changed: ["body"] });
  });

  test("a lost race writes no event", async () => {
    const { uow } = fresh();
    await uow.pluginData.create(KEY, "a", {});
    expect(await uow.pluginData.update(KEY, "a", { n: 1 }, 7)).toBeNull();
    expect(await uow.pluginData.events(COLLECTION, 0, 10)).toHaveLength(1);
  });

  test("a rollback leaves no event and no wake", async () => {
    const { uow } = fresh();
    let woke = 0;
    const off = onEventsCommitted(() => (woke += 1));
    await uow.pluginData.create(KEY, "a", { n: 1 });
    await uow.rollback();
    off();
    expect(woke).toBe(0);
    expect(await uow.pluginData.eventHead(COLLECTION)).toBe(0);
    expect(await busOf(uow).read(0, 10)).toEqual([]);
  });
});

describe("the replay of change events", () => {
  test("after_seq returns the later events in order, up to the limit", async () => {
    const { uow } = fresh();
    for (const id of ["a", "b", "c"]) {
      await uow.pluginData.create(KEY, id, {});
    }
    const all = await uow.pluginData.events(COLLECTION, 0, 10);
    expect((await uow.pluginData.events(COLLECTION, all[0]!.seq, 10)).map((event) => event.recordId)).toEqual(["b", "c"]);
    expect(await uow.pluginData.events(COLLECTION, 0, 1)).toHaveLength(1);
    expect(await uow.pluginData.eventHead(COLLECTION)).toBe(all[2]!.seq);
    expect(await uow.pluginData.events({ ...COLLECTION, tenant: "t2" }, 0, 10)).toEqual([]);
  });

  test("a cursor older than the pruned events is cursor_expired", async () => {
    const { uow, clock } = fresh();
    await uow.pluginData.create(KEY, "a", {});
    await uow.pluginData.create(KEY, "b", {});
    clock.advance(8 * 86_400);
    await uow.pluginData.create(KEY, "c", {});
    await uow.pluginData.create(KEY, "d", {});
    const seqs = (await uow.pluginData.events(COLLECTION, 0, 10)).map((event) => event.seq);
    expect(await uow.pluginData.pruneEvents(clock.now())).toBe(2);
    await expect(uow.pluginData.events(COLLECTION, seqs[0]!, 10)).rejects.toMatchObject({ code: AiErrorCode.CursorExpired });
    expect((await uow.pluginData.events(COLLECTION, seqs[1]!, 10)).map((event) => event.recordId)).toEqual(["c", "d"]);
  });

  test("a purge removes the rows and the events of the collection", async () => {
    const { uow } = fresh();
    await uow.pluginData.create(KEY, "a", {});
    expect(await uow.pluginData.purge(COLLECTION)).toBe(1);
    expect(await uow.pluginData.events(COLLECTION, 0, 10)).toEqual([]);
  });
});
