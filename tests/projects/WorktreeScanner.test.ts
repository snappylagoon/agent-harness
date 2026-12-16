import { describe, expect, test } from "bun:test";

import { IDLE_SCAN, reduceScan, ScanEventKind, ScanPhase, WorktreeScanner } from "@agent-harness/plugin-projects";
import type { IKnownScan, IWorktreeScan, ScanEvent, ScanState } from "@agent-harness/plugin-projects";

const scan = (tag: string): IWorktreeScan => ({ commonDir: "/r/.git", repoKey: "/r/.git", bare: false, entries: [{ path: tag, branch: null, head: null, bare: false, detached: false, prunable: false, locked: false, main: true }] });
const known = (tag: string, fingerprint = "f1"): IKnownScan => ({ scan: scan(tag), fingerprint });

const requested = (now: number): ScanEvent => ({ kind: ScanEventKind.Requested, now, ttlMs: 100 });
const invalidated: ScanEvent = { kind: ScanEventKind.Invalidated };
const succeeded = (tag: string): ScanEvent => ({ kind: ScanEventKind.Succeeded, known: known(tag), now: 50 });
const unchanged: ScanEvent = { kind: ScanEventKind.Unchanged, now: 60 };
const failed: ScanEvent = { kind: ScanEventKind.Failed, error: "boom", now: 70 };

const states: Record<string, ScanState> = {
  idle: IDLE_SCAN,
  scanning: { phase: ScanPhase.Scanning, last: known("old"), again: false },
  scanningAgain: { phase: ScanPhase.Scanning, last: known("old"), again: true },
  scanningCold: { phase: ScanPhase.Scanning, last: null, again: false },
  fresh: { phase: ScanPhase.Fresh, known: known("a"), at: 10 },
  stale: { phase: ScanPhase.Stale, known: known("a") },
  failed: { phase: ScanPhase.Failed, last: known("a"), error: "x", at: 5 },
};

describe("reduceScan: the transition table", () => {
  // [state, event name, event, expected phase]
  const cases: readonly [string, string, ScanEvent, ScanPhase][] = [
    ["idle", "requested", requested(0), ScanPhase.Scanning],
    ["idle", "invalidated", invalidated, ScanPhase.Idle],
    ["idle", "late succeeded", succeeded("z"), ScanPhase.Idle],
    ["scanning", "requested", requested(0), ScanPhase.Scanning],
    ["scanning", "succeeded", succeeded("n"), ScanPhase.Fresh],
    ["scanning", "unchanged", unchanged, ScanPhase.Fresh],
    ["scanning", "failed", failed, ScanPhase.Failed],
    ["scanningAgain", "succeeded", succeeded("n"), ScanPhase.Stale],
    ["scanningAgain", "unchanged", unchanged, ScanPhase.Stale],
    ["scanningCold", "unchanged", unchanged, ScanPhase.Scanning],
    ["fresh", "requested inside the ttl", requested(50), ScanPhase.Fresh],
    ["fresh", "requested after the ttl", requested(110), ScanPhase.Scanning],
    ["fresh", "invalidated", invalidated, ScanPhase.Stale],
    ["fresh", "late failed", failed, ScanPhase.Fresh],
    ["stale", "requested", requested(0), ScanPhase.Scanning],
    ["stale", "invalidated", invalidated, ScanPhase.Stale],
    ["failed", "requested", requested(0), ScanPhase.Scanning],
    ["failed", "invalidated", invalidated, ScanPhase.Failed],
  ];
  test.each(cases)("%s + %s", (state, _name, event, phase) => {
    expect(reduceScan(states[state]!, event).phase).toBe(phase);
  });

  test("a failed scan keeps the last good one, and a retry starts from it", () => {
    const next = reduceScan(states.scanning!, failed);
    expect(next).toMatchObject({ phase: ScanPhase.Failed, error: "boom", last: { scan: { entries: [{ path: "old" }] } } });
    expect(reduceScan(next, requested(0))).toMatchObject({ phase: ScanPhase.Scanning, last: { scan: { entries: [{ path: "old" }] } } });
  });
});

describe("WorktreeScanner", () => {
  const make = (options: { fail?: () => boolean; fingerprint?: () => string } = {}) => {
    const clock = { at: 0 };
    const calls = { scan: 0 };
    const scanner = new WorktreeScanner({
      ttlMs: 100,
      now: () => clock.at,
      scan: async () => {
        calls.scan += 1;
        await Promise.resolve();
        if (options.fail?.() === true) throw new Error("git exploded");
        return scan(`scan-${calls.scan}`);
      },
      fingerprint: options.fingerprint ?? (() => "f1"),
    });
    return { scanner, clock, calls };
  };

  test("parallel requests share one scan", async () => {
    const { scanner, calls } = make();
    const answers = await Promise.all([scanner.scan("/r"), scanner.scan("/r"), scanner.scan("/r")]);
    expect(calls.scan).toBe(1);
    expect(new Set(answers.map((one) => one.scan.entries[0]!.path)).size).toBe(1);
  });

  test("a request inside the ttl does not scan; after it, an unchanged fingerprint skips git", async () => {
    const { scanner, clock, calls } = make();
    await scanner.scan("/r");
    clock.at = 50;
    await scanner.scan("/r");
    clock.at = 500;
    await scanner.scan("/r");
    expect(calls.scan).toBe(1);
  });

  test("a changed fingerprint scans again, and an invalidated repository is checked at once", async () => {
    let fingerprint = "f1";
    const { scanner, clock, calls } = make({ fingerprint: () => fingerprint });
    await scanner.scan("/r");
    fingerprint = "f2";
    clock.at = 500;
    expect((await scanner.scan("/r")).scan.entries[0]!.path).toBe("scan-2");
    fingerprint = "f3";
    scanner.invalidateRepo("/r/.git");
    expect((await scanner.scan("/r")).scan.entries[0]!.path).toBe("scan-3");
    expect(calls.scan).toBe(3);
  });

  test("a failed scan answers with the last good one and its error; with none it throws", async () => {
    const flag = { fail: false };
    const { scanner, clock } = make({ fail: () => flag.fail, fingerprint: () => `f${clock.at}` });
    await expect(make({ fail: () => true }).scanner.scan("/r")).rejects.toThrow("git exploded");
    await scanner.scan("/r");
    flag.fail = true;
    clock.at = 500;
    const answer = await scanner.scan("/r");
    expect(answer.error).toBe("git exploded");
    expect(answer.scan.entries[0]!.path).toBe("scan-1");
  });
});
