import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostLogKind } from "@agent-harness/core/HostLog";

import { HostLogTail, digestHostLog, heapSlopeMbPerHour, percentile, stats, type HostLogDigest } from "../../scripts/stress/HostLogTail";

const FIXTURE = join(import.meta.dir, "fixtures", "host-log-sample.jsonl");
const sample = (): string => readFileSync(FIXTURE, "utf8");
const row = (n: number, kind: string, fields: Record<string, unknown> = {}): string => JSON.stringify({ t: new Date(Date.UTC(2026, 11, 23, 10, 0, n)).toISOString(), level: "warn", kind, pid: 1, ...fields });

describe("digest of the sample host.log", () => {
  const digest = digestHostLog(sample());
  test("counts the parsed lines per kind and skips the bad line", () => {
    expect(digest.lines).toBe(19);
    expect(digest.byKind).toMatchObject({ [HostLogKind.LoopLag]: 3, [HostLogKind.Memory]: 3, future_kind: 1 });
  });
  type Case = [string, (d: HostLogDigest) => unknown, unknown];
  test.each<Case>([
    ["loop_lag driftMs count", (d) => d.loopLag.count, 3],
    ["loop_lag driftMs p50", (d) => d.loopLag.p50, 400],
    ["loop_lag driftMs max", (d) => d.loopLag.max, 900],
    ["loop_lag inFlight max", (d) => d.loopLagInFlightMax, 8],
    ["loop_stall stallMs max", (d) => d.loopStall.max, 2500],
    ["lease_wait waitedMs p50", (d) => d.leaseWait.p50, 15_000],
    ["lease_wait waitedMs max", (d) => d.leaseWait.max, 30_000],
    ["lease_wait outcomes", (d) => d.leaseWaitOutcomes, { granted: 1, timeout: 1, settle_timeout: 1 }],
    ["lease_held heldMs max", (d) => d.leaseHeld.max, 5400],
    ["git_queue waitMs max", (d) => d.gitQueue.max, 20_000],
    ["git_queue queued max", (d) => d.gitQueueMaxQueued, 9],
    ["git_queue timedOut", (d) => d.gitQueueTimedOut, 1],
    ["slow_transaction ms p50", (d) => d.slowTransaction.p50, 450],
    ["slow_transaction statements max", (d) => d.slowTransactionMaxStatements, 12],
    ["sql_busy waitedMs max", (d) => d.sqlBusy.max, 5000],
    ["sql_busy retries sum", (d) => d.sqlBusyRetriesSum, 43],
    ["sql_busy retries max", (d) => d.sqlBusyRetriesMax, 40],
    ["sql_busy outcomes", (d) => d.sqlBusyOutcomes, { begun: 1, gave_up: 1 }],
    ["slow_request ms p50", (d) => d.slowRequest.p50, 800],
    ["slow_request status", (d) => d.slowRequestStatus, { "200": 1 }],
    ["memory rss last", (d) => d.memory.rssMbLast, 340],
    ["memory heap max", (d) => d.memory.heapUsedMbMax, 120],
    ["memory heap slope MB/h", (d) => Math.round(d.memory.heapSlopeMbPerHour), 1200],
    ["syncRunning runningMs max", (d) => d.syncRunningMax, 700],
  ])("%s", (_name, pick, expected) => expect(pick(digest)).toEqual(expected));
});

describe("digest rules", () => {
  test("the since filter drops older lines", () => {
    const text = [row(0, HostLogKind.LoopLag, { driftMs: 999 }), row(10, HostLogKind.LoopLag, { driftMs: 300 })].join("\n");
    const d = digestHostLog(text, { sinceMs: Date.UTC(2026, 11, 23, 10, 0, 5) });
    expect(d.loopLag).toMatchObject({ count: 1, max: 300 });
  });
  test("bad lines are skipped", () => {
    expect(digestHostLog(["", "nope", "[1]", "42", row(1, HostLogKind.LoopLag, { driftMs: 5 })]).lines).toBe(1);
  });
  test("loop_stall reads the first finite field", () => {
    expect(digestHostLog([row(1, "loop_stall", { ms: 7 }), row(2, "loop_stall", { driftMs: "x", stallMs: 9 })]).loopStall.max).toBe(9);
  });
  test("the optional sqlMs and awaitMs are summarised", () => {
    const d = digestHostLog([row(1, HostLogKind.SlowRequest, { ms: 600, sqlMs: 100, awaitMs: 400 }), row(2, HostLogKind.SlowTransaction, { ms: 300, sqlMs: 200 })]);
    expect([d.sqlMs.max, d.awaitMs.max]).toEqual([200, 400]);
  });
});

describe("numbers", () => {
  test.each([[[], 50, Number.NaN], [[7], 99, 7], [[5, 1, 3, 2, 4], 50, 3], [[5, 1, 3, 2, 4], 90, 5]] as const)("percentile %p p%p is %p", (values, p, expected) => expect(percentile(values, p)).toBe(expected));
  test("stats of nothing is NaN, not a throw", () => expect(stats([])).toMatchObject({ count: 0, p50: Number.NaN, max: Number.NaN }));
  test("heap slope: +60 MB in 30 minutes is 120 MB/hour", () => {
    expect(heapSlopeMbPerHour([{ atMs: 0, mb: 100 }, { atMs: 900_000, mb: 130 }, { atMs: 1_800_000, mb: 160 }])).toBeCloseTo(120, 6);
  });
  test.each([[[]], [[{ atMs: 1, mb: 1 }]], [[{ atMs: 5, mb: 1 }, { atMs: 5, mb: 2 }]]])("heap slope of %p is NaN", (samples) => expect(heapSlopeMbPerHour(samples)).toBeNaN());
});

describe("HostLogTail", () => {
  let dir: string;
  let path: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "hostlogtail-")); path = join(dir, "host.log"); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  test("a missing file gives no lines and no throw", () => {
    const tail = new HostLogTail(path);
    expect(tail.poll()).toEqual([]);
    expect(tail.digest().lines).toBe(0);
  });
  test("appended lines are picked up once", () => {
    const tail = new HostLogTail(path);
    writeFileSync(path, `${row(1, HostLogKind.LoopLag, { driftMs: 1 })}\n`);
    expect(tail.poll()).toHaveLength(1);
    expect(tail.poll()).toHaveLength(0);
    appendFileSync(path, `${row(2, HostLogKind.LoopLag, { driftMs: 2 })}\n`);
    expect(tail.poll()).toHaveLength(1);
    expect(tail.digest().loopLag.count).toBe(2);
  });
  test("a partial last line is completed on the next poll", () => {
    const tail = new HostLogTail(path);
    const whole = row(1, HostLogKind.LoopLag, { driftMs: 5 });
    writeFileSync(path, whole.slice(0, 20));
    expect(tail.poll()).toEqual([]);
    appendFileSync(path, `${whole.slice(20)}\n`);
    expect(tail.poll()).toEqual([whole]);
    expect(tail.digest().loopLag.count).toBe(1);
  });
  test("a rotation loses no lines", () => {
    const tail = new HostLogTail(path);
    writeFileSync(path, `${row(1, HostLogKind.LoopLag, { driftMs: 1 })}\n`);
    tail.poll();
    appendFileSync(path, `${row(2, HostLogKind.LoopLag, { driftMs: 2 })}\n`);
    renameSync(path, `${path}.1`);
    writeFileSync(path, `${row(3, HostLogKind.LoopLag, { driftMs: 3 })}\n`);
    expect(tail.poll()).toHaveLength(2);
    expect(tail.digest().loopLag).toMatchObject({ count: 3, max: 3 });
    expect(tail.lines).toHaveLength(3);
  });
  test("keepRaw false keeps no raw lines but still digests", () => {
    const tail = new HostLogTail(path, { keepRaw: false });
    writeFileSync(path, `${row(1, HostLogKind.LoopLag, { driftMs: 1 })}\n`);
    tail.poll();
    expect([tail.lines.length, tail.digest().lines]).toEqual([0, 1]);
  });
  test("start and stop leave no timer behind", async () => {
    const tail = new HostLogTail(path);
    writeFileSync(path, `${row(1, HostLogKind.LoopLag, { driftMs: 1 })}\n`);
    tail.start(10);
    await Bun.sleep(60);
    tail.stop();
    expect(tail.digest().lines).toBe(1);
  });
});
