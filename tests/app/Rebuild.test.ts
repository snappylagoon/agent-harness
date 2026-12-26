import { describe, expect, test } from "bun:test";

import {
  IDLE,
  PROFILE_PATTERN,
  REBUILD_STALE_MS,
  RebuildEventKind as E,
  RebuildPhase,
  RebuildState as S,
  canAck,
  canCancel,
  canStart,
  canSwap,
  parseStatus,
  slotFor,
  stepRebuild,
  viewOf,
} from "@agent-harness/app/features/rebuild/State";
import type { RebuildEvent, RebuildStatus } from "@agent-harness/app/features/rebuild/State";

const T = 1_000_000;
const start: RebuildEvent = { kind: E.Start, profile: "p", ref: "dev", slot: "B", now: T };
const building = stepRebuild(IDLE, start);
const ready = stepRebuild(building, { kind: E.Built, commit: "abc", now: T + 1 });
const swapping = stepRebuild(ready, { kind: E.Go, now: T + 2 });
const done = stepRebuild(swapping, { kind: E.Finished, now: T + 3 });
const failed = stepRebuild(building, { kind: E.Fail, step: "build", error: "boom", now: T + 4 });
const canceled = stepRebuild(building, { kind: E.Cancel, now: T + 5 });

describe("the rebuild state machine: legal transitions", () => {
  test.each([
    ["start from idle", IDLE, start, S.Building],
    ["start after done", done, start, S.Building],
    ["start after failed", failed, start, S.Building],
    ["start after canceled", canceled, start, S.Building],
    ["built", building, { kind: E.Built, commit: "abc", now: T }, S.ReadyToSwap],
    ["go", ready, { kind: E.Go, now: T }, S.Swapping],
    ["finished", swapping, { kind: E.Finished, now: T }, S.Done],
    ["fail while building", building, { kind: E.Fail, step: "s", error: "e", now: T }, S.Failed],
    ["fail while ready", ready, { kind: E.Fail, step: "s", error: "e", now: T }, S.Failed],
    ["fail while swapping", swapping, { kind: E.Fail, step: "s", error: "e", now: T }, S.Failed],
    ["cancel while building", building, { kind: E.Cancel, now: T }, S.Canceled],
    ["cancel while ready", ready, { kind: E.Cancel, now: T }, S.Canceled],
    ["ack done", done, { kind: E.Ack }, S.Idle],
    ["ack failed", failed, { kind: E.Ack }, S.Idle],
    ["ack canceled", canceled, { kind: E.Ack }, S.Idle],
  ] as [string, RebuildStatus, RebuildEvent, RebuildStatus["state"]][])("%s", (_name, from, event, to) => {
    expect(stepRebuild(from, event).state).toBe(to);
  });

  test("the phases move forward inside building and keep the run", () => {
    const next = stepRebuild(building, { kind: E.Phase, phase: RebuildPhase.Build, now: T + 9 });
    expect(next).toMatchObject({ state: S.Building, phase: RebuildPhase.Build, profile: "p", startedAt: T, updatedAt: T + 9 });
  });

  test("a failure keeps the run and says where", () => {
    expect(failed).toMatchObject({ state: S.Failed, step: "build", error: "boom", profile: "p", startedAt: T, endedAt: T + 4 });
  });
});

describe("the rebuild state machine: stale events change nothing", () => {
  test.each([
    ["start while building", building, start],
    ["start while ready", ready, start],
    ["start while swapping", swapping, start],
    ["built when idle", IDLE, { kind: E.Built, commit: "x", now: T }],
    ["built when ready", ready, { kind: E.Built, commit: "x", now: T }],
    ["go while building", building, { kind: E.Go, now: T }],
    ["go when idle", IDLE, { kind: E.Go, now: T }],
    ["finished while ready", ready, { kind: E.Finished, now: T }],
    ["cancel while swapping", swapping, { kind: E.Cancel, now: T }],
    ["cancel when done", done, { kind: E.Cancel, now: T }],
    ["fail when idle", IDLE, { kind: E.Fail, step: "s", error: "e", now: T }],
    ["fail when done", done, { kind: E.Fail, step: "s", error: "e", now: T }],
    ["ack while building", building, { kind: E.Ack }],
    ["phase when ready", ready, { kind: E.Phase, phase: RebuildPhase.Build, now: T }],
    ["beat when done", done, { kind: E.Beat, now: T + 99 }],
  ] as [string, RebuildStatus, RebuildEvent][])("%s", (_name, from, event) => {
    expect(stepRebuild(from, event)).toBe(from);
  });
});

describe("what the person may do", () => {
  test.each([
    [IDLE, { start: true, cancel: false, swap: false, ack: false }],
    [building, { start: false, cancel: true, swap: false, ack: false }],
    [ready, { start: false, cancel: true, swap: true, ack: false }],
    [swapping, { start: false, cancel: false, swap: false, ack: false }],
    [done, { start: true, cancel: false, swap: false, ack: true }],
    [failed, { start: true, cancel: false, swap: false, ack: true }],
    [canceled, { start: true, cancel: false, swap: false, ack: true }],
  ] as [RebuildStatus, { start: boolean; cancel: boolean; swap: boolean; ack: boolean }][])("%p", (status, expected) => {
    expect({ start: canStart(status), cancel: canCancel(status), swap: canSwap(status), ack: canAck(status) }).toEqual(expected);
  });
});

describe("reading the status file", () => {
  test.each([
    ["missing", null],
    ["torn", '{"state":"buil'],
    ["not an object", "7"],
    ["a state of a newer build", '{"state":"rebooting"}'],
  ])("%s reads as idle", (_name, text) => {
    expect(parseStatus(text)).toEqual(IDLE);
  });

  test("a status round-trips", () => {
    expect(parseStatus(JSON.stringify(ready))).toEqual(ready);
  });

  test("an active status that stopped beating shows as failed; a fresh one and an ended one do not", () => {
    expect(viewOf(building, T + REBUILD_STALE_MS).state).toBe(S.Building);
    expect(viewOf(building, T + REBUILD_STALE_MS + 1)).toMatchObject({ state: S.Failed, step: "runner" });
    expect(viewOf(swapping, T + 2 + REBUILD_STALE_MS + 1).state).toBe(S.Failed);
    expect(viewOf(done, T + 10 * REBUILD_STALE_MS)).toBe(done);
    expect(viewOf(IDLE, T)).toBe(IDLE);
  });
});

describe("the slot", () => {
  const slots = ["C:\\w\\app-run", "C:\\w\\app-run-b"] as const;
  test.each([
    ["the main checkout builds into the first slot", "C:\\repo", "C:\\w\\app-run"],
    ["the first slot builds into the second", "C:\\w\\app-run", "C:\\w\\app-run-b"],
    ["the second builds into the first", "C:/w/app-run-b/", "C:\\w\\app-run"],
    ["the case of the path does not matter", "c:\\W\\APP-RUN", "C:\\w\\app-run-b"],
    ["a Windows verbatim prefix on the running slot still picks the other slot", "\\\\?\\C:\\w\\app-run", "C:\\w\\app-run-b"],
  ])("%s", (_name, running, expected) => {
    expect(slotFor(running, slots)).toBe(expected);
  });
});

describe("a profile name", () => {
  test.each([
    ["os-llm-gateway", true],
    ["a", true],
    ["", false],
    ["-x", false],
    ["Upper", false],
    ["a b", false],
    ["a;b", false],
    ["a/../b", false],
    ["a".repeat(65), false],
  ])("%p is %p", (name, ok) => {
    expect(PROFILE_PATTERN.test(name)).toBe(ok);
  });
});
