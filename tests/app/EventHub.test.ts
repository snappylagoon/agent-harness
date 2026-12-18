import { expect, test } from "bun:test";
import { EventType } from "@agent-harness/event-bus";
import type { AgentClient } from "@agent-harness/client-sdk";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { createEventHub, eventHubOf } from "@agent-harness/app/features/events/EventHub";
import { TYPES, startBusInvalidation } from "@agent-harness/app/features/events/useBusInvalidation";
import { until } from "./CountingClient";

test("a listener gets only the events of its prefix; stopping removes it", () => {
  const hub = createEventHub();
  const seen: string[] = [];
  const stop = hub.on("notification.", { onEvent: (event) => seen.push(String(event.type)) });
  hub.publish({ type: "notification.created" }); hub.publish({ type: "session.changed" }); hub.publish({});
  stop(); hub.publish({ type: "notification.seen" });
  expect(seen).toEqual(["notification.created"]);
});

test("a reset tells every listener, and a listener added after the first reset is told at once", () => {
  const hub = createEventHub();
  const calls: string[] = [];
  hub.on("a.", { onEvent: () => undefined, onReset: () => calls.push("early") });
  hub.reset();
  hub.on("b.", { onEvent: () => undefined, onReset: () => calls.push("late") });
  hub.reset();
  expect(calls).toEqual(["early", "late", "early", "late"]);
});

test("the hub of a client is one object", () => {
  const client = {} as AgentClient;
  expect(eventHubOf(client)).toBe(eventHubOf(client));
});

test("the one stream of a window carries the notification and self-edit families", () => {
  expect(TYPES).toContain("notification.**");
  expect(TYPES).toContain("self_edit.**");
});

test("a window with listeners for notifications and self-edit holds one events.subscribe, and they get their events from it", async () => {
  const demo = createDemoBackend({ validate: true });
  let subscriptions = 0;
  const events = Object.create(demo.client.events) as AgentClient["events"];
  events.subscribe = (params, options) => { subscriptions++; return demo.client.events.subscribe(params, options); };
  const client = { ...demo.client, events } as AgentClient;
  const got: string[] = [];
  const hub = eventHubOf(client);
  const stops = [hub.on("notification.", { onEvent: (e) => got.push(String(e.type)) }), hub.on("self_edit.", { onEvent: (e) => got.push(String(e.type)) })];
  const stop = startBusInvalidation(client, () => undefined);
  try {
    await until(() => subscriptions >= 1, "the stream opened");
    await demo.bus.publish({ type: EventType.SelfEditApprovalRequested, source: "host", subject: "x", data: { approval_id: "a" } });
    await until(() => got.includes(EventType.SelfEditApprovalRequested), "the self-edit event reached its listener");
    expect(subscriptions).toBe(1);
  } finally { stop(); stops.forEach((s) => s()); }
});
