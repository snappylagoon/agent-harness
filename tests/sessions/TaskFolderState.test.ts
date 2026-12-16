import { describe, expect, test } from "bun:test";

import { TaskFolderPhase } from "@agent-harness/core";
import { isInFlight, reduceTaskFolder, TaskFolderEventKind, TaskFolderTransitionError } from "@agent-harness/sessions/services/TaskFolderState";
import type { TaskFolderEvent } from "@agent-harness/sessions/services/TaskFolderState";

type State = TaskFolderPhase | null;
const K = TaskFolderEventKind;
const P = TaskFolderPhase;

const EVENTS: Record<string, TaskFolderEvent> = {
  [K.CreateRequested]: { kind: K.CreateRequested },
  [K.RepoReady]: { kind: K.RepoReady, repo: "a" },
  [K.AllReady]: { kind: K.AllReady },
  [K.RepoFailed]: { kind: K.RepoFailed, repo: "a" },
  [K.RolledBack]: { kind: K.RolledBack },
  [K.RemoveRequested]: { kind: K.RemoveRequested },
  [K.Removed]: { kind: K.Removed },
  [K.RemoveFailed]: { kind: K.RemoveFailed, code: "worktree_dirty" },
  [K.FolderVanished]: { kind: K.FolderVanished },
  [K.Recreate]: { kind: K.Recreate },
  [K.Forget]: { kind: K.Forget },
};
const STATES: readonly State[] = [null, P.Creating, P.Ready, P.RollingBack, P.Removing, P.Missing];

const LEGAL: ReadonlyArray<readonly [State, string, State]> = [
  [null, K.CreateRequested, P.Creating],
  [P.Creating, K.RepoReady, P.Creating],
  [P.Creating, K.AllReady, P.Ready],
  [P.Creating, K.RepoFailed, P.RollingBack],
  [P.RollingBack, K.RolledBack, null],
  [P.Ready, K.RemoveRequested, P.Removing],
  [P.Removing, K.Removed, null],
  [P.Removing, K.RemoveFailed, P.Ready],
  [P.Ready, K.FolderVanished, P.Missing],
  [P.Missing, K.Recreate, P.Creating],
  [P.Missing, K.Forget, null],
];

// progress events outside creating, and a repeated end event when there is no phase
const STALE: ReadonlyArray<readonly [State, string]> = [
  ...STATES.filter((state) => state !== P.Creating).flatMap((state) => [K.RepoReady, K.RepoFailed, K.AllReady].map((kind) => [state, kind] as const)),
  [null, K.RolledBack],
  [null, K.Removed],
];

const key = (state: State, kind: string): string => `${state}/${kind}`;
const known = new Set([...LEGAL.map(([s, k]) => key(s, k)), ...STALE.map(([s, k]) => key(s, k))]);

describe("reduceTaskFolder", () => {
  test.each(LEGAL)("%s + %s -> %s", (from, kind, to) => {
    expect(reduceTaskFolder(from, EVENTS[kind]!)).toEqual({ kind: "moved", phase: to });
  });

  test.each(STALE)("%s + %s is dropped", (from, kind) => {
    expect(reduceTaskFolder(from, EVENTS[kind]!)).toEqual({ kind: "dropped" });
  });

  const illegal = STATES.flatMap((state) => Object.keys(EVENTS).filter((kind) => !known.has(key(state, kind))).map((kind) => [state, kind] as const));

  test("the illegal table is the cross product minus legal minus stale", () => {
    expect(illegal.length).toBe(STATES.length * Object.keys(EVENTS).length - LEGAL.length - STALE.length);
  });

  test.each(illegal)("%s + %s throws a typed error", (from, kind) => {
    expect(() => reduceTaskFolder(from, EVENTS[kind]!)).toThrow(TaskFolderTransitionError);
  });

  test("the error carries the state and the event", () => {
    try {
      reduceTaskFolder(P.Ready, EVENTS[K.CreateRequested]!);
      throw new Error("no throw");
    } catch (error) {
      expect(error).toBeInstanceOf(TaskFolderTransitionError);
      expect(error).toMatchObject({ from: P.Ready, event: K.CreateRequested });
    }
  });

  test("isInFlight is true for creating, rolling_back and removing only", () => {
    expect(STATES.filter(isInFlight)).toEqual([P.Creating, P.RollingBack, P.Removing]);
  });
});

describe("task folder lifecycle", () => {
  const run = (start: State, kinds: readonly string[]): State => kinds.reduce<State>((state, kind) => {
    const next = reduceTaskFolder(state, EVENTS[kind]!);
    return next.kind === "moved" ? next.phase : state;
  }, start);

  test("create, then remove", () => {
    expect(run(null, [K.CreateRequested, K.RepoReady, K.RepoReady, K.AllReady])).toBe(P.Ready);
    expect(run(P.Ready, [K.RemoveRequested, K.Removed])).toBe(null);
  });

  test("a failed create rolls back to none, and a late RepoReady is dropped", () => {
    expect(run(null, [K.CreateRequested, K.RepoReady, K.RepoFailed, K.RolledBack, K.RepoReady])).toBe(null);
  });

  test("a failed remove returns to ready", () => {
    expect(run(P.Ready, [K.RemoveRequested, K.RemoveFailed])).toBe(P.Ready);
  });

  test("a vanished folder is recreated or forgotten", () => {
    expect(run(P.Ready, [K.FolderVanished, K.Recreate, K.AllReady])).toBe(P.Ready);
    expect(run(P.Ready, [K.FolderVanished, K.Forget])).toBe(null);
  });
});
