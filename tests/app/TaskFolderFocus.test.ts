import { describe, expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { FOCUS_DEBOUNCE_MS, createDebounce } from "@agent-harness/app/features/projects/TaskFolderFocus";
import type { Timers } from "@agent-harness/app/features/projects/TaskFolderFocus";

// A fake clock: `at(ms)` moves time and runs the timers that fall due.
function clock() {
  let now = 0;
  let next = 1;
  const pending = new Map<number, { due: number; run: () => void }>();
  const timers: Timers = {
    set: (run, ms) => {
      pending.set(next, { due: now + ms, run });
      return next++;
    },
    clear: (handle) => void pending.delete(handle as number),
  };
  const at = (ms: number): void => {
    now = ms;
    for (const [id, one] of [...pending]) {
      if (one.due <= now) {
        pending.delete(id);
        one.run();
      }
    }
  };
  return { timers, at };
}

describe("focus debounce", () => {
  const cases: Array<[string, number[], number[], number]> = [
    ["three focuses inside the quiet time make one call", [0, 50, 100], [100 + FOCUS_DEBOUNCE_MS], 1],
    ["a focus after the quiet time makes a second call", [0, 400], [FOCUS_DEBOUNCE_MS, 400 + FOCUS_DEBOUNCE_MS], 2],
    ["no call before the quiet time ends", [0], [FOCUS_DEBOUNCE_MS - 1], 0],
  ];
  test.each(cases)("%s", (_name, focuses, checks, expected) => {
    const { timers, at } = clock();
    let calls = 0;
    const debounce = createDebounce(() => void calls++, FOCUS_DEBOUNCE_MS, timers);
    const events = [...focuses.map((ms) => ({ ms, focus: true })), ...checks.map((ms) => ({ ms, focus: false }))].sort((a, b) => a.ms - b.ms || Number(b.focus) - Number(a.focus));
    for (const event of events) {
      at(event.ms);
      if (event.focus) {
        debounce.trigger();
      }
    }
    expect(calls).toBe(expected);
  });

  test("cancel drops a waiting call", () => {
    const { timers, at } = clock();
    let calls = 0;
    const debounce = createDebounce(() => void calls++, FOCUS_DEBOUNCE_MS, timers);
    debounce.trigger();
    debounce.cancel();
    at(1000);
    expect(calls).toBe(0);
  });
});

describe("demo projects.workspaces.status", () => {
  test("answers a clean live status for each git repo of a task folder, refresh or not", async () => {
    const { client } = createDemoBackend({ validate: true });
    const project = await client.projects.create({ name: "Shop", repos: [String.raw`C:\Work\shop-git`] });
    await client.projects.workspaces.create({ projectId: project.id, name: "t1" });
    for (const refresh of [undefined, true]) {
      const { items } = await client.projects.workspaces.status({ projectId: project.id, refresh });
      expect(items.map((one) => [one.name, one.freshness])).toEqual([["t1", "live"]]);
      for (const repo of items[0]?.repos ?? []) {
        expect([repo.dirtyCount, repo.ahead, repo.behind, repo.base]).toEqual([0, 0, 0, "main"]);
      }
    }
  });
});
