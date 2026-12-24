import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { EventType } from "@agent-harness/event-bus";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { keys } from "@agent-harness/app/client/Query";
import { createVisibleInvalidator } from "@agent-harness/app/features/events/VisibleInvalidate";
import type { VisibilityDoc } from "@agent-harness/app/features/events/VisibleInvalidate";
import { busTiming, invalidatesOf, projectWorkspaceKeys, startBusInvalidation } from "@agent-harness/app/features/events/useBusInvalidation";
import { SESSION } from "@agent-harness/app/features/events/invalidation/Keys";

import { sleep, until } from "./CountingClient";

const saved = { ...busTiming };
const stops: (() => void)[] = [];
beforeEach(() => Object.assign(busTiming, { debounceMs: 20, worktreeDebounceMs: 300, firstPauseMs: 10, longestPauseMs: 20 }));
afterEach(() => {
  while (stops.length > 0) stops.pop()!();
  Object.assign(busTiming, saved);
});

const ids = (list: readonly (readonly unknown[])[]): string[] => list.map((key) => JSON.stringify(key)).sort();
const scoped = projectWorkspaceKeys("p1");

describe("project events invalidate the keys of their project", () => {
  test.each([
    [EventType.ProjectWorktreesChanged, scoped],
    [EventType.TaskFolderChanged, scoped],
    [EventType.TaskFolderCreated, [...scoped, keys.projects.summaries]],
    [EventType.TaskFolderRemoved, [...scoped, keys.projects.summaries, ...SESSION]],
  ] as const)("%s", (type, wanted) => {
    expect(invalidatesOf(type, { project_id: "p1" })).toEqual(wanted);
  });

  test("the scoped keys name the project and no other", () => {
    const other = projectWorkspaceKeys("p2");
    expect(ids(scoped).some((key) => ids(other).includes(key))).toBe(false);
    expect(ids(scoped)).not.toContain(JSON.stringify(keys.projects.all));
  });

  test.each([undefined, {}, { project_id: "" }, { project_id: 3 }])("a missing project id keeps the broad refresh: %j", (data) => {
    expect(invalidatesOf(EventType.ProjectWorktreesChanged, data)).toEqual([keys.projects.all]);
  });
});

test("a burst of worktrees_changed events gives one invalidation", async () => {
  const demo = createDemoBackend({ validate: true });
  const calls: string[][] = [];
  stops.push(startBusInvalidation(demo.client, (list) => calls.push(ids(list))));
  await until(() => calls.length === 1, "the first look");
  await sleep(3 * busTiming.debounceMs);
  for (let n = 0; n < 10; n++) {
    await demo.bus.publish({ type: EventType.ProjectWorktreesChanged, source: "host", subject: "p1", data: { project_id: "p1" } });
    await sleep(5);
  }
  await until(() => calls.length === 2, "one scoped invalidation");
  await sleep(3 * busTiming.worktreeDebounceMs);
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(ids(scoped));
});

describe("a hidden window", () => {
  const world = () => {
    const calls: { queryKey: unknown; refetchType: unknown }[] = [];
    const listeners = new Set<() => void>();
    const doc: VisibilityDoc & { visibilityState: string } = {
      visibilityState: "hidden",
      addEventListener: (_type, listener) => void listeners.add(listener),
      removeEventListener: (_type, listener) => void listeners.delete(listener),
    };
    const queries = { invalidateQueries: (filters: { queryKey: unknown; refetchType: unknown }) => { calls.push(filters); return Promise.resolve(); } };
    return { calls, doc, listeners, invalidator: createVisibleInvalidator(queries as never, doc) };
  };

  test("marks stale without a refetch, and refetches the active queries on return", () => {
    const { calls, doc, listeners, invalidator } = world();
    invalidator.invalidate(scoped);
    invalidator.invalidate(scoped);
    expect(calls.every((call) => call.refetchType === "none")).toBe(true);
    calls.length = 0;
    doc.visibilityState = "visible";
    for (const listener of listeners) listener();
    expect(calls.map((call) => call.queryKey)).toEqual([...scoped]);
    expect(calls.every((call) => call.refetchType === "active")).toBe(true);
  });

  test("a visible window refetches the active queries now", () => {
    const { calls, doc, invalidator } = world();
    doc.visibilityState = "visible";
    invalidator.invalidate(scoped);
    expect(calls.every((call) => call.refetchType === "active")).toBe(true);
    expect(calls).toHaveLength(scoped.length);
  });
});
