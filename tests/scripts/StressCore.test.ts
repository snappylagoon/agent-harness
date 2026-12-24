import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { STRESS_CONTROL_MARKER } from "@agent-harness/plugin-providers/StressScript";

import { TERMINAL_TURN_STATES, controlMessage, createDriver } from "../../scripts/stress/Driver";
import { MetricsCollector, countCodes, errorCodeOf, parsePsMb, parseTasklistMb, summarizeOps, summarizeRss } from "../../scripts/stress/Metrics";
import { STALE_LOCK_MESSAGE, acquireStressLock, processAlive, startStressHost } from "../../scripts/stress/Spawn";

const lockDir = (): string => mkdtempSync(join(tmpdir(), "stress-core-test-"));
const quiet = (): void => undefined;

test("a free lock is taken and released once", async () => {
  const dir = lockDir();
  const path = join(dir, "x.lock");
  const lock = await acquireStressLock({ path, timeoutMs: 100, pid: 4242, log: quiet });
  expect(readFileSync(path, "utf8")).toBe("4242");
  lock.release();
  lock.release();
  expect(existsSync(path)).toBe(false);
  rmSync(dir, { recursive: true, force: true });
});

test("the lock of a dead owner is taken over", async () => {
  const dir = lockDir();
  const path = join(dir, "x.lock");
  writeFileSync(path, "111");
  const lock = await acquireStressLock({ path, timeoutMs: 100, pid: 222, pidAlive: () => false, log: quiet });
  expect(readFileSync(path, "utf8")).toBe("222");
  lock.release();
  rmSync(dir, { recursive: true, force: true });
});

test("the lock of a live owner ends in STALE: stress lock after the timeout, with one waiting line", async () => {
  const dir = lockDir();
  const path = join(dir, "x.lock");
  writeFileSync(path, "111");
  const lines: string[] = [];
  let clock = 0;
  const attempt = acquireStressLock({ path, timeoutMs: 500, pid: 222, pidAlive: () => true, now: () => clock, sleep: async (ms) => void (clock += ms), pollMs: 200, log: (l) => lines.push(l) });
  await expect(attempt).rejects.toThrow(STALE_LOCK_MESSAGE);
  expect(lines.filter((l) => l.includes("waiting"))).toHaveLength(1);
  expect(lines.some((l) => l.startsWith(STALE_LOCK_MESSAGE))).toBe(true);
  expect(readFileSync(path, "utf8")).toBe("111");
  rmSync(dir, { recursive: true, force: true });
});

test("a release of a lock now owned by another process leaves it", async () => {
  const dir = lockDir();
  const path = join(dir, "x.lock");
  const lock = await acquireStressLock({ path, timeoutMs: 100, pid: 1, log: quiet });
  writeFileSync(path, "2");
  lock.release();
  expect(existsSync(path)).toBe(true);
  rmSync(dir, { recursive: true, force: true });
});

test("this process is alive and a huge pid is not", () => {
  expect(processAlive(process.pid)).toBe(true);
  expect(processAlive(2 ** 22 + 12345)).toBe(false);
});

test.each([
  [[1, 2, 3, 4, 5, 6, 7, 8, 9, 10], { count: 10, p50: 5, p90: 9, max: 10 }],
  [[7], { count: 1, p50: 7, p90: 7, max: 7 }],
])("latency stats of %j", (values, want) => {
  const records = values.map((ms) => ({ op: "turns.start", ms }));
  expect(summarizeOps(records)["turns.start"]).toMatchObject({ ...want, errors: 0 });
});

test("errors are counted per operation and per code", () => {
  const records = [
    { op: "turns.start", ms: 1 },
    { op: "turns.start", ms: 2, code: "queue_full" },
    { op: "turns.answer", ms: 3, code: "not_awaiting" },
    { op: "turns.answer", ms: 4, code: "not_awaiting" },
  ];
  expect(countCodes(records)).toEqual({ queue_full: 1, not_awaiting: 2 });
  expect(summarizeOps(records)["turns.answer"]?.errors).toBe(2);
});

test.each([
  ['"bun.exe","1234","Console","1","123,456 K"', 123456 / 1024],
  ["INFO: No tasks are running which match the specified criteria.", undefined],
])("tasklist output %j", (text, want) => {
  expect(parseTasklistMb(text)).toBe(want);
});

test.each([
  ["  20480\n", 20],
  ["", undefined],
])("ps output %j", (text, want) => {
  expect(parsePsMb(text)).toBe(want);
});

test("rss summary holds the last and the max sample", () => {
  expect(summarizeRss([{ atMs: 1, mb: 100 }, { atMs: 2, mb: 300 }, { atMs: 3, mb: 200 }])).toEqual({ samples: 3, lastMb: 200, maxMb: 300 });
  expect(summarizeRss([]).samples).toBe(0);
});

test("a timed call records its latency, and its code when it throws", async () => {
  const metrics = new MetricsCollector();
  await metrics.time("a", async () => 1);
  await expect(metrics.time("b", async () => { throw Object.assign(new Error("x"), { code: "invalid_input" }); })).rejects.toThrow("x");
  const summary = metrics.summary();
  expect(summary.ops["a"]?.count).toBe(1);
  expect(summary.errorsByCode).toEqual({ invalid_input: 1 });
  expect(metrics.format().some((l) => l.startsWith("b "))).toBe(true);
});

test("an error without a wire code is counted as unknown", () => {
  expect(errorCodeOf(new Error("x"))).toBe("unknown");
});

test("the control line starts with the marker and holds the script as JSON", () => {
  const message = controlMessage({ script: "chat" }, "hello");
  expect(message.split("\n")[0]).toBe(`${STRESS_CONTROL_MARKER} {"script":"chat"}`);
  expect(message.endsWith("\nhello")).toBe(true);
  expect(TERMINAL_TURN_STATES.has("final_answer")).toBe(true);
});

test("a real offline host: one project, one session, one chat turn, then a clean stop", async () => {
  const host = await startStressHost({ id: "core-test" });
  let stopped = false;
  try {
    const metrics = new MetricsCollector({ hostLogPath: host.hostLogPath, pid: host.pid });
    const driver = createDriver({ url: host.url, token: host.token, metrics });
    await driver.waitHealthy(10_000);
    const project = await driver.createProject("stress-core");
    const session = await driver.createSession({ project: project.id });
    const started = await driver.startScript(session.id, { script: "chat" });
    expect(started.turnId).not.toBeNull();
    const followed = await driver.followTurn(session.id, started.turnId!, 20_000);
    expect(followed).toMatchObject({ timedOut: false, state: "final_answer" });
    expect(metrics.summary().ops["turn_complete"]?.count).toBe(1);
    await driver.close();
  } finally {
    await host.stop();
    stopped = true;
  }
  expect(stopped).toBe(true);
  expect(existsSync(host.dataDir)).toBe(false);
  expect(processAlive(host.pid)).toBe(false);
}, 60_000);
