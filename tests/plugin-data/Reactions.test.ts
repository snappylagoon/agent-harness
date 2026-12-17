import { expect, test } from "bun:test";

import { PluginChangeOp, PluginReactionActionKind, PluginReactionDeliveryState, MAX_REACTION_DEPTH } from "@agent-harness/core";
import { ReactionDispatcher, reactionWriteMeta } from "@agent-harness/plugin-data";
import type { ReactionActionResult } from "@agent-harness/plugin-data";
import { newPluginReaction } from "@agent-harness/sessions";
import type { PluginEventRecord, PluginReactionDeliveryRecord, PluginReactionRecord } from "@agent-harness/sessions";

// The dispatcher over fakes: a list of events, an in-memory reaction store, a clock and one scripted action.

const event = (seq: number, over: Partial<PluginEventRecord> = {}): PluginEventRecord => ({
  seq, id: `e${seq}`, tenant: "t", plugin: "p", collection: "c", recordId: "r", op: PluginChangeOp.Create, before: null, after: { s: "x" },
  changed: null, version: 1, schemaVersion: 1, scopeKind: "user", scopeId: "u", occurredAt: new Date(0), causedBy: null, correlationId: null, depth: 0, ...over,
});

function setup(events: PluginEventRecord[], over: Partial<PluginReactionRecord> = {}, script: ReactionActionResult[] = [{ ok: true }]) {
  const reaction = newPluginReaction({ id: "r1", tenant: "t", plugin: "p", collection: "c", ops: [PluginChangeOp.Create], action: { kind: PluginReactionActionKind.Webhook, url: "https://x.test", secret_ref: "s" }, createdBy: "u", maxAttempts: 2, backoffSeconds: [1], ...over });
  const state = { reaction, deliveries: new Map<string, PluginReactionDeliveryRecord>() };
  const calls: string[] = [];
  let now = 0;
  const reactions = {
    listReactions: async () => [state.reaction],
    getReaction: async () => state.reaction,
    putReaction: async (r: PluginReactionRecord) => (state.reaction = r),
    enqueueDelivery: async (d: PluginReactionDeliveryRecord) => !state.deliveries.has(d.eventId) && (state.deliveries.set(d.eventId, d), true),
    dueDeliveries: async (at: Date) => [...state.deliveries.values()].filter((d) => d.state === PluginReactionDeliveryState.Pending && (d.nextAttemptAt === null || d.nextAttemptAt <= at)),
    saveDelivery: async (d: PluginReactionDeliveryRecord) => (state.deliveries.set(d.eventId, d), d),
    listDeliveries: async (_id: string, s?: string) => [...state.deliveries.values()].filter((d) => s === undefined || d.state === s),
  };
  const action = async (_r: PluginReactionRecord, e: PluginEventRecord, ctx: { dedupeKey: string; depth: number }) => {
    calls.push(`${ctx.dedupeKey}@${ctx.depth}`);
    return script[Math.min(calls.length - 1, script.length - 1)]!;
  };
  const dispatcher = new ReactionDispatcher({
    tenant: "t",
    reactions: reactions as never,
    data: { events: async (_k, after, limit) => events.filter((e) => e.seq > after).slice(0, limit), eventHead: async () => events.length },
    actions: { automation: action, webhook: action, agent_wake: action },
    now: () => new Date(now),
    sweepIntervalMs: 0,
  });
  return { state, calls, dispatcher, tick: (ms: number) => (now += ms) };
}

test("a matching event is delivered once, even when swept twice", async () => {
  const { state, calls, dispatcher } = setup([event(1)]);
  await dispatcher.sweep();
  await dispatcher.sweep();
  expect(calls).toEqual(["r1:e1@1"]);
  expect(state.deliveries.get("e1")?.state).toBe(PluginReactionDeliveryState.Delivered);
  expect(state.reaction.cursorSeq).toBe(1);
});

test("events that do not match, or are too deep, are skipped and the cursor still moves", async () => {
  const cases: readonly [string, PluginEventRecord, Partial<PluginReactionRecord>][] = [
    ["op", event(1, { op: PluginChangeOp.Delete }), {}],
    ["scope", event(1, { scopeId: "other" }), { scopeKind: "user", scopeId: "u" }],
    ["filter", event(1), { filter: { field: "s", op: "eq", value: "y" } as never }],
    ["depth", event(1, { depth: MAX_REACTION_DEPTH }), {}],
  ];
  for (const [name, e, over] of cases) {
    const { state, calls, dispatcher } = setup([e], over);
    await dispatcher.sweep();
    expect([name, calls, state.deliveries.size, state.reaction.cursorSeq]).toEqual([name, [], 0, 1]);
  }
});

test("a failure retries after the backoff, then goes dead; retry brings it back", async () => {
  const { state, calls, dispatcher, tick } = setup([event(1)], {}, [{ ok: false, error: "boom" }, { ok: false, error: "boom" }, { ok: true }]);
  await dispatcher.sweep();
  expect(state.deliveries.get("e1")).toMatchObject({ state: "pending", attempts: 1 });
  await dispatcher.sweep();
  expect(calls.length).toBe(1); // not due yet
  tick(1000);
  await dispatcher.sweep();
  expect(state.deliveries.get("e1")).toMatchObject({ state: "dead", attempts: 2, lastError: "boom" });
  expect((await dispatcher.listFailures("r1")).length).toBe(1);
  expect(await dispatcher.retry("r1", "e1")).toBe(true);
  await dispatcher.sweep();
  expect(state.deliveries.get("e1")?.state).toBe(PluginReactionDeliveryState.Delivered);
});

test("a write made by a reaction carries depth plus 1 and the chain id", () => {
  expect(reactionWriteMeta(event(1, { depth: 2, correlationId: "c9" }), "r1")).toMatchObject({ depth: 3, correlationId: "c9", causedBy: { id: "r1" } });
});
