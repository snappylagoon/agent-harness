import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HostLogKind } from "@agent-harness/core/HostLog";
import { consumerRows } from "@agent-harness/api/ConsumerPlugins";
import { serve } from "@agent-harness/api/Serve";
import type { ServeResult } from "@agent-harness/api/Serve";

// --log-file / AGENT_HARNESS_LOG_FILE: the sidecar's standard output and standard error are also appended to a file (docs/API_SERVER.md).

const results: NonNullable<ServeResult>[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(results.splice(0).map((started) => started.server.stop()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

const ways = [
  { name: "the flag", args: (file: string) => ["--log-file", file], env: (_file: string) => ({}) },
  { name: "the environment", args: (_file: string) => [] as string[], env: (file: string) => ({ AGENT_HARNESS_LOG_FILE: file }) },
];

// no launch token: the host has no auth seam, so the server writes an `api:` line on standard error
async function start(way: (typeof ways)[number], out: (line: string) => void): Promise<{ readonly file: string; readonly started: NonNullable<ServeResult> }> {
  const dir = mkdtempSync(join(tmpdir(), "serve-log-"));
  dirs.push(dir);
  const file = join(dir, "nested", "sidecar.log");
  const started = await serve(["--data", dir, "--port", "0", ...way.args(file)], way.env(file), out, {
    defaultAgentModel: "fake:scripted",
    defaultPlugins: (data) => consumerRows(data) as never,
  });
  if (started === null) {
    throw new Error("serve did not start");
  }
  results.push(started);
  return { file, started };
}

test.each(ways)("the listening line is appended to the file, folders made: $name", async (way) => {
  const printed: string[] = [];
  const { file, started } = await start(way, (line) => printed.push(line));
  expect(readFileSync(file, "utf8")).toContain(`{"event":"listening","port":${started.server.port},"url":"${started.server.url}"}\n`);
  expect(printed).toHaveLength(1);
});

test.each(ways)("a standard error line is appended to the file: $name", async (way) => {
  const { file } = await start(way, () => undefined);
  const lines = readFileSync(file, "utf8").split("\n").filter((line) => line.startsWith("api: the host has no auth seam"));
  expect(lines).toHaveLength(1);
});

test("a closed standard output does not stop the server and the file still gets the line", async () => {
  const { file, started } = await start(ways[0]!, () => {
    throw Object.assign(new Error("write EPIPE"), { code: "EPIPE" });
  });
  expect(readFileSync(file, "utf8")).toContain('"event":"listening"');
  expect((await fetch(`${started.server.url}/healthz`)).status).toBe(200);
});

test("stopping the server gives the console back", async () => {
  const before = console.error;
  const { started } = await start(ways[0]!, () => undefined);
  expect(console.error).not.toBe(before);
  await started.server.stop();
  expect(console.error).toBe(before);
});

test("without the option the console tee defaults to <data>/logs/sidecar.log and host.log gets host_start and host_stop", async () => {
  const dir = mkdtempSync(join(tmpdir(), "serve-default-"));
  dirs.push(dir);
  const started = await serve(["--data", dir, "--port", "0"], {}, () => undefined, { defaultAgentModel: "fake:scripted", defaultPlugins: (data) => consumerRows(data) as never });
  expect(readFileSync(join(dir, "logs", "sidecar.log"), "utf8")).toContain('"event":"listening"');
  await started!.server.stop();
  const kinds = readFileSync(join(dir, "logs", "host.log"), "utf8").trim().split("\n").map((row) => JSON.parse(row) as { kind: string; version?: string; dataDir?: string });
  expect(kinds.map((row) => row.kind)).toEqual(expect.arrayContaining([HostLogKind.HostStart, HostLogKind.HostStop]));
  expect(kinds.find((row) => row.kind === HostLogKind.HostStart)?.dataDir).toBe(dir);
});
