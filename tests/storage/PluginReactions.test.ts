import { describe, expect, test } from "bun:test";

import { PluginReactionDeliveryState as S } from "@agent-harness/core";
import { newPluginReaction, newPluginReactionDelivery } from "@agent-harness/sessions/records/index";
import { fresh } from "../db/support";

// Reaction bindings and deliveries (docs/STORAGE.md, "Plugin reaction tables") on the store the tests run on.

const ACTION = { kind: "webhook", url: "https://x.test/h", secret_ref: "r" } as const;
const binding = (id: string) => newPluginReaction({ id, tenant: "t1", plugin: "notes", collection: "note", ops: ["create"], action: ACTION, createdBy: "u1" });

describe("plugin reactions", () => {
  test("a binding round-trips and the list narrows by field", async () => {
    const { uow } = fresh();
    await uow.pluginReactions.putReaction({ ...binding("r1"), filter: { field: "a", op: "eq", value: 1 } });
    await uow.pluginReactions.putReaction({ ...binding("r2"), collection: "other", enabled: false });
    expect(await uow.pluginReactions.getReaction("t1", "r1")).toMatchObject({ ops: ["create"], action: ACTION, filter: { field: "a", op: "eq", value: 1 }, enabled: true, cursorSeq: 0 });
    expect((await uow.pluginReactions.listReactions("t1", { collection: "other" })).map((r) => r.id)).toEqual(["r2"]);
    expect((await uow.pluginReactions.listReactions("t1", { enabled: true })).map((r) => r.id)).toEqual(["r1"]);
  });

  test("the cursor only moves forward", async () => {
    const { uow } = fresh();
    await uow.pluginReactions.putReaction(binding("r1"));
    for (const [seq, expected] of [[5, 5], [3, 5], [9, 9]] as const) {
      await uow.pluginReactions.advanceCursor("t1", "r1", seq);
      expect((await uow.pluginReactions.getReaction("t1", "r1"))?.cursorSeq).toBe(expected);
    }
  });

  test("enqueueing the same event twice is one delivery, and due deliveries are ordered", async () => {
    const { uow } = fresh();
    const repo = uow.pluginReactions;
    expect(await repo.enqueueDelivery(newPluginReactionDelivery({ reactionId: "r1", eventId: "e2", eventSeq: 2 }))).toBe(true);
    expect(await repo.enqueueDelivery(newPluginReactionDelivery({ reactionId: "r1", eventId: "e2", eventSeq: 2 }))).toBe(false);
    await repo.enqueueDelivery(newPluginReactionDelivery({ reactionId: "r1", eventId: "e1", eventSeq: 1 }));
    await repo.enqueueDelivery(newPluginReactionDelivery({ reactionId: "r1", eventId: "e3", eventSeq: 3, nextAttemptAt: new Date(Date.now() + 60_000) }));
    expect(await repo.listDeliveries("r1")).toHaveLength(3);
    expect((await repo.dueDeliveries(new Date(), 10)).map((x) => x.eventId)).toEqual(["e1", "e2"]);
    const first = (await repo.dueDeliveries(new Date(), 1))[0]!;
    await repo.saveDelivery({ ...first, state: S.Delivered, attempts: 1 });
    expect((await repo.dueDeliveries(new Date(), 10)).map((x) => x.eventId)).toEqual(["e2"]);
    expect((await repo.listDeliveries("r1", S.Delivered)).map((x) => x.eventId)).toEqual(["e1"]);
  });

  test("deleting a binding deletes its deliveries", async () => {
    const { uow } = fresh();
    await uow.pluginReactions.putReaction(binding("r1"));
    await uow.pluginReactions.enqueueDelivery(newPluginReactionDelivery({ reactionId: "r1", eventId: "e1", eventSeq: 1 }));
    expect(await uow.pluginReactions.deleteReaction("t1", "r1")).toBe(true);
    expect(await uow.pluginReactions.deleteReaction("t1", "r1")).toBe(false);
    expect(await uow.pluginReactions.listDeliveries("r1")).toEqual([]);
  });
});
