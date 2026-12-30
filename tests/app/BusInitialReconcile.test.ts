import { afterEach, beforeEach, expect, test } from "bun:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { QueryKey } from "@tanstack/react-query";
import type { AgentClient } from "@agent-harness/client-sdk";
import { EventType } from "@agent-harness/event-bus";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { keys } from "@agent-harness/app/client/Query";
import { busTiming, startBusInvalidation } from "@agent-harness/app/features/events/useBusInvalidation";
import { createVisibleInvalidator } from "@agent-harness/app/features/events/VisibleInvalidate";
import type { VisibilityDoc } from "@agent-harness/app/features/events/VisibleInvalidate";
import { sleep, until } from "./CountingClient";

const saved = { ...busTiming };
const stops: (() => void)[] = [];
beforeEach(() => Object.assign(busTiming, { debounceMs: 10, firstPauseMs: 10, longestPauseMs: 20 }));
afterEach(() => {
  while (stops.length) stops.pop()!();
  Object.assign(busTiming, saved);
});

function world(doc?: VisibilityDoc) {
  const demo = createDemoBackend({ validate: true, retention: { maxEvents: 2 } });
  const queries = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity, gcTime: Infinity } } });
  const visible = createVisibleInvalidator(queries, doc);
  stops.push(() => { visible.stop(); queries.clear(); });
  let subscribed = false;
  let reconnect = () => {};
  const events = Object.create(demo.client.events) as AgentClient["events"];
  const watch = (queryKey: QueryKey, first?: Promise<number>) => {
    const count = { calls: 0 };
    const observer = new QueryObserver(queries, { queryKey, queryFn: () => {
      count.calls++;
      return count.calls === 1 && first ? first : Promise.resolve(count.calls);
    } });
    stops.push(observer.subscribe(() => {}));
    return count;
  };
  return { demo, queries, events, watch, subscribed: () => subscribed, reconnect: () => reconnect(),
    start(atSubscribe?: () => void) {
      events.subscribe = (params, options) => {
        subscribed = true;
        reconnect = () => options?.onReconnected?.({ head: null });
        atSubscribe?.();
        return demo.client.events.subscribe(params, options);
      };
      stops.push(startBusInvalidation({ ...demo.client, events } as AgentClient, visible.invalidate, { queries }));
    },
  };
}

const transcript = keys.sessions.transcript("warm", null);
const changes = keys.sessions.turnChanges("warm");

test("first open reconciles existing queries and leaves later chat reads alone", async () => {
  const w = world();
  const older = w.watch(keys.sessions.get("warm"));
  await until(() => w.queries.getQueryState(keys.sessions.get("warm"))?.fetchStatus === "idle", "old snapshot");
  w.start();
  await until(w.subscribed, "subscription");
  const thread = w.watch(transcript);
  const turns = w.watch(changes);
  await until(() => older.calls === 2 && thread.calls === 1 && turns.calls === 1, "first reconciliation");
  await sleep(4 * busTiming.debounceMs);
  expect([older.calls, thread.calls, turns.calls]).toEqual([2, 1, 1]);
});

test("queries started while the initial cursor read is pending are reconciled", async () => {
  const w = world();
  let finish!: () => void;
  w.events.read = async params => {
    const head = await w.demo.client.events.read(params);
    await new Promise<void>(resolve => { finish = resolve; });
    return head;
  };
  w.start();
  await until(() => finish !== undefined, "cursor read");
  const older = w.watch(transcript);
  await until(() => w.queries.getQueryState(transcript)?.fetchStatus === "idle", "snapshot during cursor read");
  finish();
  await until(() => older.calls === 2, "older query reconciliation");
});

test("an in-flight older read is reconciled after its stale answer settles", async () => {
  const w = world();
  let finish!: (value: number) => void;
  const older = w.watch(transcript, new Promise(resolve => { finish = resolve; }));
  w.start();
  await until(w.subscribed, "subscription");
  finish(1);
  await until(() => older.calls === 2 && w.queries.getQueryData(transcript) === 2, "reconciled answer");
});

test.each([false, true])("first reconciliation uses exact keys across visibility (hidden=%s)", async hidden => {
  let visibilityState = hidden ? "hidden" : "visible";
  let changed = () => {};
  const w = world({ get visibilityState() { return visibilityState; },
    addEventListener(_type, listener) { changed = listener; }, removeEventListener() {},
  });
  const parent = w.watch(keys.sessions.all);
  await until(() => w.queries.getQueryState(keys.sessions.all)?.fetchStatus === "idle", "old parent query");
  let late: { calls: number } | undefined;
  // Synchronous subscription work can mount a descendant before reconciliation.
  w.start(() => { late = w.watch(transcript); });
  await until(w.subscribed, "subscription");
  visibilityState = "visible";
  changed();
  await until(() => parent.calls === 2 && late?.calls === 1, "exact initial selection");
  await sleep(4 * busTiming.debounceMs);
  expect(late?.calls).toBe(1);
});

test("cursor replay still refreshes a later query after a commit before subscribe", async () => {
  const w = world();
  w.events.read = async params => {
    const head = await w.demo.client.events.read(params);
    await w.demo.bus.publish({ type: EventType.TurnChangesRecorded, source: "host", subject: "warm", data: { session_id: "warm" } });
    return head;
  };
  let late: { calls: number } | undefined;
  w.start(() => { late = w.watch(changes); });
  await until(() => late?.calls === 2, "commit replayed after its cursor");
});

test("SDK reconnect still recovers queries created after first open", async () => {
  const w = world();
  w.start();
  await until(w.subscribed, "subscription");
  const late = w.watch(transcript);
  await until(() => w.queries.getQueryState(transcript)?.fetchStatus === "idle", "new snapshot");
  w.reconnect();
  await until(() => late.calls === 2, "full reconnect recovery");
});

test("a retention gap still recovers queries created after first open", async () => {
  const w = world();
  w.start();
  await until(w.subscribed, "subscription");
  const late = w.watch(transcript);
  await until(() => w.queries.getQueryState(transcript)?.fetchStatus === "idle", "new snapshot");
  w.demo.faults.dropConnections();
  for (let n = 0; n < 6; n++) {
    await w.demo.bus.publish({ type: EventType.MemoryChanged, source: "host", subject: "memory", data: { n } });
  }
  await until(() => late.calls === 2, "full gap recovery");
});
