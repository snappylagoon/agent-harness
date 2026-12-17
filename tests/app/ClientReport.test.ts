import { expect, test } from "bun:test";

import { BATCH_MS, MAX_PER_MINUTE, createClientReporter, reportingFetch } from "@agent-harness/app/lib/ClientReport";
import type { ClientReportEvent } from "@agent-harness/app/lib/ClientReport";
import { ClientEventKind } from "@agent-harness/protocol";

// The app's reports to the host log are batched, rate limited and hold no content (docs/LOGGING.md).

function harness() {
  let clock = 0;
  const timers: { run: () => void; ms: number }[] = [];
  const batches: ClientReportEvent[][] = [];
  const reporter = createClientReporter({ now: () => clock, setTimer: (run, ms) => void timers.push({ run, ms }) });
  reporter.attach((events) => void batches.push([...events]));
  return { reporter, batches, timers, advance: (ms: number) => void (clock += ms) };
}

test("events are sent in one batch after the batch delay", () => {
  const { reporter, batches, timers } = harness();
  reporter.report({ kind: ClientEventKind.LongTask, ms: 350.4 });
  reporter.report({ kind: ClientEventKind.Error, message: "x".repeat(500) });
  expect(batches).toEqual([]);
  expect(timers).toHaveLength(1);
  expect(timers[0]!.ms).toBe(BATCH_MS);
  timers[0]!.run();
  expect(batches).toHaveLength(1);
  expect(batches[0]![0]).toEqual({ kind: "longtask", ms: 350 });
  expect(batches[0]![1]!.message).toHaveLength(200);
});

test("past the per-minute limit events are dropped, and the next minute starts again", () => {
  const { reporter, batches, timers, advance } = harness();
  for (let index = 0; index < MAX_PER_MINUTE + 5; index += 1) {
    reporter.report({ kind: ClientEventKind.LongTask, ms: 300 });
  }
  expect(reporter.dropped()).toBe(5);
  while (timers.length > 0) timers.shift()!.run();
  expect(batches.flat()).toHaveLength(MAX_PER_MINUTE);
  advance(60_000);
  reporter.report({ kind: ClientEventKind.LongTask, ms: 300 });
  expect(reporter.dropped()).toBe(5);
});

test("events reported before a sender is attached wait for it", () => {
  const reporter = createClientReporter({ setTimer: (run) => void run() });
  reporter.report({ kind: ClientEventKind.Error });
  const batches: unknown[] = [];
  reporter.attach((events) => void batches.push(events));
  expect(batches).toHaveLength(1);
});

test.each([
  { name: "a fast ok call", times: [0, 10], status: 200, kind: undefined },
  { name: "a slow call", times: [0, 1500], status: 200, kind: ClientEventKind.SlowFetch },
  { name: "a server error", times: [0, 10], status: 503, kind: ClientEventKind.FailedFetch },
])("fetch wrapper: $name", async ({ times, status, kind }) => {
  const { reporter, timers, batches } = harness();
  const clock = [...times];
  const wrapped = reportingFetch((async () => new Response("secret body", { status })) as unknown as typeof fetch, reporter, () => clock.shift() ?? 0);
  await wrapped("http://127.0.0.1:1/api/v1/harness/sessions?token=secret", { method: "GET" });
  timers.shift()?.run();
  const sent = batches.flat();
  expect(sent.map((event) => event.kind)).toEqual(kind === undefined ? [] : [kind]);
  expect(JSON.stringify(sent)).not.toContain("secret");
  if (kind !== undefined) expect(sent[0]!.name).toBe("GET /api/v1/harness/sessions");
});

test("a thrown fetch is reported and rethrown, an abort is not, and the log call itself is never reported", async () => {
  const { reporter, timers, batches } = harness();
  const failing = reportingFetch((async () => { throw new TypeError("network down"); }) as unknown as typeof fetch, reporter, () => 0);
  await expect(failing("http://x/api/v1/harness/a")).rejects.toThrow("network down");
  const aborting = reportingFetch((async () => { throw new DOMException("stop", "AbortError"); }) as unknown as typeof fetch, reporter, () => 0);
  await expect(aborting("http://x/api/v1/harness/b")).rejects.toThrow();
  const own = reportingFetch((async () => { throw new TypeError("down"); }) as unknown as typeof fetch, reporter, () => 0);
  await expect(own("http://x/api/v1/harness/client-log", { method: "POST" })).rejects.toThrow();
  timers.shift()?.run();
  expect(batches.flat().map((event) => event.name)).toEqual(["GET /api/v1/harness/a"]);
});
