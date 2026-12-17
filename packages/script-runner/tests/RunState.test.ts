import { describe, expect, test } from "bun:test";

import { initialRunState, reduceRun, RunPhase, type RunEvent, type RunState } from "../src/RunState.ts";

const running: RunState = { phase: RunPhase.running, pid: 1 };
const failed: RunState = { phase: RunPhase.failed, exitCode: 2, message: "x" };

describe("run lifecycle reducer", () => {
  const rows: ReadonlyArray<readonly [string, RunState, RunEvent, RunPhase]> = [
    ["starting + spawned", initialRunState, { kind: "spawned", pid: 1 }, RunPhase.running],
    ["starting + spawn_error", initialRunState, { kind: "spawn_error", message: "no" }, RunPhase.failed],
    ["starting + timeout", initialRunState, { kind: "timeout" }, RunPhase.timed_out],
    ["starting + abort", initialRunState, { kind: "abort" }, RunPhase.aborted],
    ["running + exit 0", running, { kind: "exited", code: 0 }, RunPhase.finished],
    ["running + exit 3", running, { kind: "exited", code: 3 }, RunPhase.failed],
    ["running + signal", running, { kind: "exited", code: null }, RunPhase.failed],
    ["running + timeout", running, { kind: "timeout" }, RunPhase.timed_out],
    ["running + abort", running, { kind: "abort" }, RunPhase.aborted],
    ["running + spawn_error is stale", running, { kind: "spawn_error", message: "late" }, RunPhase.running],
    ["running + spawned again is stale", running, { kind: "spawned", pid: 2 }, RunPhase.running],
  ];
  test.each(rows)("%s", (_name, from, event, to) => {
    expect(reduceRun(from, event).phase).toBe(to);
  });

  const terminals: RunState[] = [{ phase: RunPhase.finished }, failed, { phase: RunPhase.timed_out }, { phase: RunPhase.aborted }];
  const events: RunEvent[] = [{ kind: "spawned", pid: 1 }, { kind: "exited", code: 0 }, { kind: "spawn_error", message: "m" }, { kind: "timeout" }, { kind: "abort" }];
  test.each(terminals.flatMap((state) => events.map((event) => [state.phase, event.kind, state, event] as const)))("%s ignores a later %s", (_p, _k, state, event) => {
    expect(reduceRun(state, event)).toBe(state);
  });

  test("a failed exit keeps the code", () => {
    expect(reduceRun(running, { kind: "exited", code: 7 })).toMatchObject({ phase: RunPhase.failed, exitCode: 7 });
  });
});
