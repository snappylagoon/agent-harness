import { describe, expect, test } from "bun:test";

import { INITIAL_LOAD_STATE, LoadEventKind, LoadPhase, isBusy, reduceLoad, staleLine, valueOf } from "@agent-harness/app/features/git/PrLoadState";
import type { LoadEvent, LoadState } from "@agent-harness/app/features/git/PrLoadState";

type S = LoadState<string>;
type E = LoadEvent<string>;
const K = LoadEventKind;
const run = (...events: E[]): S => events.reduce<S>(reduceLoad, INITIAL_LOAD_STATE);

const idle: S = { phase: LoadPhase.Idle };
const loading: S = { phase: LoadPhase.Loading };
const ready: S = { phase: LoadPhase.Ready, value: "v5", revision: 5 };
const refreshing: S = { phase: LoadPhase.Refreshing, value: "v5", revision: 5 };
const failed: S = { phase: LoadPhase.Error, message: "boom" };
const unavailable: S = { phase: LoadPhase.Unavailable, reason: "no gh" };
const staleReady: S = { phase: LoadPhase.Ready, value: "v5", revision: 5, staleSince: 100, error: "x" };

const loaded = (revision: number): E => ({ kind: K.Loaded, value: `v${revision}`, revision });
const fail = (at: number): E => ({ kind: K.Failed, message: "net", at });

describe("the load transitions", () => {
  const cases: readonly (readonly [label: string, from: S, event: E, phase: LoadPhase, same: boolean])[] = [
    ["idle opens to loading", idle, { kind: K.Open }, LoadPhase.Loading, false],
    ["loading loads to ready", loading, loaded(1), LoadPhase.Ready, false],
    ["loading fails to error", loading, fail(1), LoadPhase.Error, false],
    ["loading becomes unavailable", loading, { kind: K.Unavailable, reason: "r" }, LoadPhase.Unavailable, false],
    ["ready refreshes", ready, { kind: K.Refresh }, LoadPhase.Refreshing, false],
    ["ready is invalidated by a newer revision", ready, { kind: K.Invalidated, revision: 6 }, LoadPhase.Refreshing, false],
    ["ready ignores an invalidation at the held revision", ready, { kind: K.Invalidated, revision: 5 }, LoadPhase.Ready, true],
    ["ready ignores an invalidation of a lower revision", ready, { kind: K.Invalidated, revision: 4 }, LoadPhase.Ready, true],
    ["ready takes a newer pushed value", ready, loaded(6), LoadPhase.Ready, false],
    ["ready ignores a lower revision loaded", ready, loaded(4), LoadPhase.Ready, true],
    ["ready ignores a duplicate loaded", ready, loaded(5), LoadPhase.Ready, true],
    ["refreshing loads to ready", refreshing, loaded(6), LoadPhase.Ready, false],
    ["refreshing ignores a lower revision loaded", refreshing, loaded(3), LoadPhase.Refreshing, true],
    ["refreshing fails back to ready", refreshing, fail(9), LoadPhase.Ready, false],
    ["refreshing becomes unavailable", refreshing, { kind: K.Unavailable, reason: "r" }, LoadPhase.Unavailable, false],
    ["refreshing ignores a duplicate invalidation", refreshing, { kind: K.Invalidated, revision: 6 }, LoadPhase.Refreshing, true],
    ["refreshing ignores a refresh", refreshing, { kind: K.Refresh }, LoadPhase.Refreshing, true],
    ["idle ignores loaded", idle, loaded(1), LoadPhase.Idle, true],
    ["idle ignores failed", idle, fail(1), LoadPhase.Idle, true],
    ["idle ignores refresh", idle, { kind: K.Refresh }, LoadPhase.Idle, true],
    ["loading ignores open", loading, { kind: K.Open }, LoadPhase.Loading, true],
    ["loading ignores invalidated", loading, { kind: K.Invalidated, revision: 2 }, LoadPhase.Loading, true],
    ["ready ignores failed", ready, fail(1), LoadPhase.Ready, true],
    ["ready ignores open", ready, { kind: K.Open }, LoadPhase.Ready, true],
    ["error ignores loaded", failed, loaded(1), LoadPhase.Error, true],
    ["error ignores refresh", failed, { kind: K.Refresh }, LoadPhase.Error, true],
    ["unavailable ignores loaded", unavailable, loaded(1), LoadPhase.Unavailable, true],
  ];
  test.each(cases)("%s", (_label, from, event, phase, same) => {
    const next = reduceLoad(from, event);
    expect(next.phase).toBe(phase);
    if (same) expect(next).toBe(from);
  });
});

describe("close", () => {
  const states: readonly (readonly [string, S])[] = [["idle", idle], ["loading", loading], ["ready", ready], ["refreshing", refreshing], ["error", failed], ["unavailable", unavailable]];
  test.each(states)("from %s goes to idle", (_label, from) => {
    expect(reduceLoad(from, { kind: K.Close }).phase).toBe(LoadPhase.Idle);
  });
});

describe("the held value", () => {
  test("refreshing keeps the value and revision", () => {
    const state = run({ kind: K.Open }, loaded(5), { kind: K.Refresh });
    expect(state).toEqual({ phase: LoadPhase.Refreshing, value: "v5", revision: 5, staleSince: undefined, error: undefined });
    expect(valueOf(state)).toBe("v5");
  });
  test("a failed refresh keeps the value and shows staleSince and the error", () => {
    const state = run({ kind: K.Open }, loaded(5), { kind: K.Refresh }, fail(200));
    expect(state).toEqual({ phase: LoadPhase.Ready, value: "v5", revision: 5, staleSince: 200, error: "net" });
    expect(staleLine(state)).toContain("net");
  });
  test("a second failure keeps the time of the first", () => {
    const state = reduceLoad(reduceLoad(staleReady, { kind: K.Refresh }), fail(900));
    expect(state).toMatchObject({ phase: LoadPhase.Ready, staleSince: 100, error: "net" });
  });
  test("a good refresh clears staleSince and the error", () => {
    const state = reduceLoad(reduceLoad(staleReady, { kind: K.Refresh }), loaded(6));
    expect(state).toEqual({ phase: LoadPhase.Ready, value: "v6", revision: 6 });
    expect(staleLine(state)).toBeNull();
  });
  test("a duplicate invalidation never starts a second refresh loop", () => {
    const once = run({ kind: K.Open }, loaded(5), { kind: K.Invalidated, revision: 6 });
    expect(reduceLoad(once, { kind: K.Invalidated, revision: 6 })).toBe(once);
  });
});

describe("the derived flags", () => {
  const cases: readonly (readonly [string, S, boolean, string | undefined])[] = [
    ["idle", idle, false, undefined],
    ["loading", loading, true, undefined],
    ["ready", ready, false, "v5"],
    ["refreshing", refreshing, true, "v5"],
    ["error", failed, false, undefined],
    ["unavailable", unavailable, false, undefined],
  ];
  test.each(cases)("%s", (_label, state, busy, value) => {
    expect(isBusy(state)).toBe(busy);
    expect(valueOf(state)).toBe(value);
  });
});
