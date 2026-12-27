import { afterEach, beforeEach, expect, test } from "bun:test";

import { SessionActivity } from "@agent-harness/protocol";
import { EventType } from "@agent-harness/event-bus";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { busTiming, startBusInvalidation } from "@agent-harness/app/features/events/useBusInvalidation";
import { createQueryClient, keys, QueryObserver } from "@agent-harness/app/client/Query";

import { createVisibleInvalidator } from "@agent-harness/app/features/events/VisibleInvalidate";
import { sleep, until } from "./CountingClient";


const saved = { ...busTiming };
const stops: (() => void)[] = [];
beforeEach(() => Object.assign(busTiming, { debounceMs: 20, firstPauseMs: 10, longestPauseMs: 20 }));
afterEach(() => {
  while (stops.length > 0) stops.pop()!();
  Object.assign(busTiming, saved);
});

const SESSION = "s1";
const LIST = keys.sessions.list({ project: "p1" });
const READ_AT_BOUNDARY = [LIST, keys.sessions.transcript(SESSION, null), keys.sessions.thread(SESSION, null), keys.sessions.timelines(SESSION), keys.sessions.queue(SESSION), keys.sessions.get(SESSION), keys.sessions.context(SESSION, null), keys.sessions.turns(SESSION, "t1")];
const OTHER_SESSION = [keys.sessions.transcript("s2", null), keys.sessions.thread("s2", null), keys.sessions.timelines("s2"), keys.sessions.queue("s2"), keys.sessions.get("s2"), keys.sessions.context("s2", null), keys.sessions.turns("s2", "t2")];
const ATTENTION = keys.sessions.attention("p1");
const NOT_READ = [keys.sessions.gitBranches(SESSION), keys.sessions.settings(SESSION), keys.sessions.project(SESSION), keys.sessions.agent(SESSION), keys.sessions.branchChanges(SESSION)];
const ATTENTION_EVENTS = new Set<string>([EventType.TurnStarted, EventType.TurnEnded, EventType.TurnFailed, EventType.TurnCancelled, EventType.TurnWaiting]);
type QueryKey = readonly unknown[];

test.each([
  { name: "initial activity", queryKey: keys.sessions.activity, cached: false },
  { name: "project branches", queryKey: keys.projects.gitBranches("p1", null), cached: true },
  { name: "session branches", queryKey: keys.sessions.gitBranches(SESSION), cached: true },
  { name: "subagent refresh", queryKey: keys.subagents.of({ sessionId: SESSION }), cached: true },
])("completion during $name gets one fresh snapshot without a click", async ({ queryKey, cached }) => {
  const queries = createQueryClient();
  const visible = createVisibleInvalidator(queries, undefined);
  stops.push(visible.stop);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let reads = 0;
  if (cached) queries.setQueryData(queryKey, ["previous"]);
  const observer = new QueryObserver(queries, { queryKey, staleTime: 0, queryFn: async () => {
    if (++reads === 1) { await gate; return ["running"]; }
    return [];
  } });
  stops.push(observer.subscribe(() => undefined));
  visible.invalidate([queryKey]);
  visible.invalidate([queryKey]);
  expect(reads).toBe(1);
  release();
  await until(() => observer.getCurrentResult().data?.length === 0, "fresh idle snapshot", 500);
  expect(reads).toBe(2);
});

test("a child finishing clears both its activity and its idle parent's background work without navigation", async () => {
  const { demo, queries } = await world();
  let active: SessionActivity[] = [SessionActivity.Background, SessionActivity.Turn];
  const observer = new QueryObserver(queries, { queryKey: keys.sessions.activity, queryFn: async () => active });
  stops.push(observer.subscribe(() => undefined));
  await until(() => observer.getCurrentResult().data?.length === 2, "initial activity");
  active = [SessionActivity.Background, SessionActivity.Background];
  await demo.bus.publish({ type: EventType.TurnActivityChanged, source: "host", subject: SESSION, data: { session_id: SESSION } });
  await until(() => observer.getCurrentResult().data?.[1] === SessionActivity.Background, "gray child during finalization", 1000);
  active = [];
  await demo.bus.publish({ type: EventType.TurnEnded, source: "host", subject: SESSION, data: { session_id: SESSION } });
  await until(() => observer.getCurrentResult().data?.length === 0, "activity after completion", 1000);
});

async function world() {
  const demo = createDemoBackend({ validate: true });
  const queries = createQueryClient();
  const counts = new Map<string, number>();
  const idOf = (key: QueryKey): string => JSON.stringify(key);
  for (const key of [...READ_AT_BOUNDARY, ATTENTION, ...NOT_READ, ...OTHER_SESSION]) {
    const observer = new QueryObserver(queries, { queryKey: key, queryFn: async () => { counts.set(idOf(key), (counts.get(idOf(key)) ?? 0) + 1); return { n: counts.get(idOf(key)) }; }, staleTime: 60_000 });
    stops.push(observer.subscribe(() => undefined));
  }
  await until(() => [...READ_AT_BOUNDARY, ATTENTION, ...NOT_READ, ...OTHER_SESSION].every((key) => counts.has(idOf(key))), "the first reads");
  const invalidate = (list: readonly QueryKey[]): void => { for (const queryKey of list) void queries.invalidateQueries({ queryKey, refetchType: "active" }); };
  stops.push(startBusInvalidation(demo.client, invalidate));
  await sleep(3 * busTiming.debounceMs);
  counts.clear();
  return { demo, counts, idOf, queries };
}

test.each([
  [EventType.TurnStarted],
  [EventType.TurnEnded],
  [EventType.TurnFailed],
  [EventType.TurnCancelled],
  [EventType.TurnWaiting],
  [EventType.TurnQueueChanged],
  [EventType.JobFinished],
  [EventType.AssignmentFinished],
] as const)("%s reads no query of the chat more than once and none of the git or settings reads", async (type) => {
  const { demo, counts, idOf } = await world();
  await demo.bus.publish({ type, source: "host", subject: SESSION, data: { session_id: SESSION } });
  await sleep(6 * busTiming.debounceMs);
  if (type === EventType.TurnQueueChanged) expect(counts.get(idOf(LIST))).toBe(1);
  if (ATTENTION_EVENTS.has(type)) expect(counts.get(idOf(keys.sessions.transcript(SESSION, null)))).toBe(1);
  for (const key of NOT_READ) expect({ key: idOf(key), n: counts.get(idOf(key)) ?? 0 }).toEqual({ key: idOf(key), n: 0 });
  expect(counts.get(idOf(ATTENTION)) ?? 0).toBe(ATTENTION_EVENTS.has(type) ? 1 : 0);
  if (type !== EventType.JobFinished && type !== EventType.AssignmentFinished) {
    for (const key of OTHER_SESSION) expect(counts.get(idOf(key)) ?? 0).toBe(0);
  }
  for (const count of counts.values()) expect(count).toBeLessThanOrEqual(1);
  expect(counts.size).toBeLessThanOrEqual(READ_AT_BOUNDARY.length + (ATTENTION_EVENTS.has(type) ? 1 : 0) + (type === EventType.JobFinished || type === EventType.AssignmentFinished ? OTHER_SESSION.length : 0));
});

test("a whole boundary (state change, end, queue, snapshot) in one burst reads each query at most once", async () => {
  const { demo, counts, idOf } = await world();
  for (const type of [EventType.SessionUpdated, EventType.TurnEnded, EventType.TurnQueueChanged, EventType.TurnChangesRecorded, EventType.SessionUpdated, EventType.TurnStarted]) {
    await demo.bus.publish({ type, source: "host", subject: SESSION, data: { session_id: SESSION } });
  }
  await sleep(6 * busTiming.debounceMs);
  for (const count of counts.values()) expect(count).toBeLessThanOrEqual(1);
  for (const key of OTHER_SESSION) expect(counts.get(idOf(key)) ?? 0).toBe(0);
  expect(counts.size).toBeLessThanOrEqual(READ_AT_BOUNDARY.length + 3);
});

test("a resumed held turn (turn.started, no approval.settled) refreshes the waiting approvals once", async () => {
  const { demo, counts, idOf, queries } = await world();
  const waitingKey = keys.approvals.waiting;
  let reads = 0;
  const observer = new QueryObserver(queries, { queryKey: waitingKey, queryFn: async () => { reads += 1; return []; }, staleTime: 60_000 });
  stops.push(observer.subscribe(() => undefined));
  await until(() => reads === 1, "the first waiting read");
  await demo.bus.publish({ type: EventType.TurnStarted, source: "host", subject: SESSION, data: { session_id: SESSION } });
  await until(() => reads === 2, "the waiting refresh after turn.started");
  await sleep(6 * busTiming.debounceMs);
  expect(reads).toBe(2);
  expect(counts.get(idOf(ATTENTION)) ?? 0).toBe(1);
});
