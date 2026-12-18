import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostLogKind, configureHostLog, flushHostLog, resetHostLogForTests } from "@agent-harness/core/HostLog";
import { logClientEvents } from "@agent-harness/host/methods/ClientLog";
import { CLIENT_LOG_MAX_EVENTS, ClientEventKind, METHODS } from "@agent-harness/protocol";

// `client.log` writes the app's events to the host log as client_event (docs/LOGGING.md)

let dir = "";
afterEach(() => {
  resetHostLogForTests();
  rmSync(dir, { recursive: true, force: true });
});

test.each([
  { kind: ClientEventKind.LongTask, level: "warn" },
  { kind: ClientEventKind.SlowFetch, level: "warn" },
  { kind: ClientEventKind.FailedFetch, level: "error" },
  { kind: ClientEventKind.Error, level: "error" },
  { kind: ClientEventKind.ResizeProbe, level: "info" },
])("a $kind event is a client_event line at level $level, with its own kind as `event`", ({ kind, level }) => {
  dir = mkdtempSync(join(tmpdir(), "client-log-"));
  resetHostLogForTests(); // drop lines other files logged before the host log was configured
  configureHostLog({ dir });
  expect(logClientEvents({ caller: { id: "u1" } as never, events: [{ kind, name: "GET /x", ms: 321 }] })).toBe(1);
  flushHostLog();
  const row = JSON.parse(readFileSync(join(dir, "host.log"), "utf8").trim());
  expect(row).toMatchObject({ kind: HostLogKind.ClientEvent, level, event: kind, name: "GET /x", ms: 321, callerId: "u1" });
});

test("the method refuses a batch over the limit and an unknown key (no content field)", () => {
  const params = (METHODS["client.log"] as unknown as { params: { safeParse: (value: unknown) => { success: boolean } } }).params;
  const event = { kind: ClientEventKind.Error, message: "x" };
  expect(params.safeParse({ events: Array.from({ length: CLIENT_LOG_MAX_EVENTS }, () => event) }).success).toBe(true);
  expect(params.safeParse({ events: Array.from({ length: CLIENT_LOG_MAX_EVENTS + 1 }, () => event) }).success).toBe(false);
  expect(params.safeParse({ events: [{ ...event, body: "secret" }] }).success).toBe(false);
});
