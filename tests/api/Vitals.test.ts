import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostLogKind, HostLogThresholdMs, configureHostLog, flushHostLog, resetHostLogForTests } from "@agent-harness/core/HostLog";
import { CounterName, registerCounter, resetCountersForTests } from "@agent-harness/core/Counters";
import { resetSyncCallsForTests, syncCall } from "@agent-harness/core/SyncCalls";
import { RequestTracker } from "@agent-harness/api/Requests";
import { installCrashHandlers, resetHeapSnapshotForTests, startVitals } from "@agent-harness/api/Vitals";


const dirs: string[] = [];
afterEach(() => {
  resetHostLogForTests();
  resetSyncCallsForTests();
  resetCountersForTests();
  resetHeapSnapshotForTests();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function logged(): { kind: string; [key: string]: unknown }[] {
  flushHostLog();
  return readFileSync(join(dirs[0]!, "host.log"), "utf8").trim().split("\n").map((row) => JSON.parse(row));
}
function start(): void {
  dirs.push(mkdtempSync(join(tmpdir(), "vitals-")));
  configureHostLog({ dir: dirs[0]! });
}

test("a blocked event loop logs loop_lag with the requests in flight", async () => {
  start();
  const requests = new RequestTracker();
  requests.begin("sessions.list");
  const stop = startVitals({ requests, tickMs: 20, memoryMs: 60_000 });
  await Bun.sleep(30);
  const until = performance.now() + 400;
  while (performance.now() < until) {
  }
  await Bun.sleep(50);
  stop();
  const lag = logged().find((row) => row.kind === HostLogKind.LoopLag) as { driftMs: number; ops: { op: string }[] } | undefined;
  expect(lag?.driftMs).toBeGreaterThan(200);
  expect(lag?.ops[0]?.op).toBe("sessions.list");
});

test("the memory sample has rss, heap and the request and job counts", async () => {
  start();
  const stop = startVitals({ requests: new RequestTracker(), runningJobs: () => 2, memoryMs: 20 });
  await Bun.sleep(80);
  stop();
  const sample = logged().find((row) => row.kind === HostLogKind.Memory);
  expect(sample).toMatchObject({ inFlight: 0, runningJobs: 2 });
  expect(sample?.["rssMb"]).toBeGreaterThan(0);
});

test("a tracked request above the threshold logs slow_request with its operation; a fast one does not", async () => {
  start();
  const requests = new RequestTracker();
  requests.begin("fast", true)();
  const slow = requests.begin("sessions.list", true);
  expect(requests.count).toBe(1);
  await Bun.sleep(HostLogThresholdMs.SlowRequest + 30);
  slow();
  expect(requests.count).toBe(0);
  const rows = logged().filter((row) => row.kind === HostLogKind.SlowRequest);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ op: "sessions.list" });
});

test("an unhandled rejection is logged with its stack; an exception also exits non-zero", () => {
  start();
  const exits: number[] = [];
  // A serve() started by an earlier file of a full run may leave its real handler (it exits the process): set it aside.
  const others = { rejection: process.listeners("unhandledRejection"), exception: process.listeners("uncaughtException") };
  process.removeAllListeners("unhandledRejection");
  process.removeAllListeners("uncaughtException");
  const remove = installCrashHandlers({ exit: (code) => exits.push(code) });
  process.emit("unhandledRejection", new Error("boom-rejection"), Promise.resolve());
  expect(exits).toEqual([]);
  process.emit("uncaughtException", new Error("boom-exception"), "uncaughtException");
  remove();
  for (const listener of others.rejection) process.on("unhandledRejection", listener);
  for (const listener of others.exception) process.on("uncaughtException", listener);
  const crashes = logged().filter((row) => row.kind === HostLogKind.Crash) as unknown as { source: string; error: { stack: string } }[];
  expect(crashes.map((row) => row.source)).toEqual(["unhandledRejection", "uncaughtException"]);
  expect(crashes[0]!.error.stack).toContain("boom-rejection");
  expect(exits).toEqual([1]);
});

test("loop_lag names the slow sync call that blocked the loop", async () => {
  start();
  const stop = startVitals({ requests: new RequestTracker(), tickMs: 20, memoryMs: 60_000 });
  await Bun.sleep(30);
  syncCall("git status", () => {
    const until = performance.now() + 300;
    while (performance.now() < until) {
    }
  });
  await Bun.sleep(50);
  stop();
  const lag = logged().find((row) => row.kind === HostLogKind.LoopLag) as { syncRecent?: { label: string; ms: number }[] } | undefined;
  expect(lag?.syncRecent?.[0]?.label).toBe("git status");
});

test("the memory sample carries the heap stats and every registered owner counter", async () => {
  start();
  registerCounter(CounterName.FeedChannels, () => 7);
  const stop = startVitals({ requests: new RequestTracker(), memoryMs: 20 });
  await Bun.sleep(80);
  stop();
  const sample = logged().find((row) => row.kind === HostLogKind.Memory);
  expect(sample?.["heapSize"]).toBeGreaterThan(0);
  expect(sample?.["objectCount"]).toBeGreaterThan(0);
  expect(sample?.["extraMemorySize"]).toBeGreaterThanOrEqual(0);
  expect(sample?.[CounterName.FeedChannels]).toBe(7);
});

test("one heap snapshot is written when the heap passes the threshold, however many samples follow", async () => {
  start();
  const paths: string[] = [];
  const stop = startVitals({ requests: new RequestTracker(), memoryMs: 20, heapSnapshotMb: 0.001, writeSnapshot: (path) => paths.push(path) });
  await Bun.sleep(120);
  stop();
  expect(paths).toHaveLength(1);
  expect(paths[0]).toContain(dirs[0]!);
  const notices = logged().filter((row) => row.kind === HostLogKind.Notice);
  expect(notices).toHaveLength(1);
});

test("no heap snapshot is written when the threshold is unset", async () => {
  start();
  const paths: string[] = [];
  const saved = process.env["AGENT_HARNESS_HEAP_SNAPSHOT_MB"];
  delete process.env["AGENT_HARNESS_HEAP_SNAPSHOT_MB"];
  const stop = startVitals({ requests: new RequestTracker(), memoryMs: 20, writeSnapshot: (path) => paths.push(path) });
  await Bun.sleep(80);
  stop();
  if (saved !== undefined) process.env["AGENT_HARNESS_HEAP_SNAPSHOT_MB"] = saved;
  expect(paths).toEqual([]);
});
