import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { consumerRows } from "@agent-harness/api/ConsumerPlugins";
import { serve } from "@agent-harness/api/Serve";
import type { ServeResult } from "@agent-harness/api/Serve";

// The desktop webview calls the sidecar from its own origin: the server sends a CORS header only for the origins it was told (docs/API_SERVER.md).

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

async function healthz(env: Record<string, string | undefined>, origin: string): Promise<Response> {
  const dir = mkdtempSync(join(tmpdir(), "serve-cors-"));
  dirs.push(dir);
  const started = await serve(["--data", dir, "--port", "0"], { AGENT_HARNESS_LAUNCH_TOKEN: "launch-token-for-the-test", ...env }, () => undefined, {
    defaultAgentModel: "fake:scripted",
    defaultPlugins: (data) => consumerRows(data) as never,
  });
  if (started === null) {
    throw new Error("serve did not start");
  }
  results.push(started);
  return await fetch(`${started.server.url}/healthz`, { headers: { Origin: origin } });
}

test("AGENT_HARNESS_CORS_ORIGINS names the origins that may call the server", async () => {
  const response = await healthz({ AGENT_HARNESS_CORS_ORIGINS: "http://localhost:1420, http://tauri.localhost" }, "http://tauri.localhost");
  expect(response.headers.get("access-control-allow-origin")).toBe("http://tauri.localhost");
});

test("with no origin named, and for an origin not named, no CORS header is sent", async () => {
  expect((await healthz({}, "http://localhost:1420")).headers.get("access-control-allow-origin")).toBeNull();
  expect((await healthz({ AGENT_HARNESS_CORS_ORIGINS: "http://localhost:1420" }, "http://evil.example")).headers.get("access-control-allow-origin")).toBeNull();
});

// the trace store: --trace, AGENT_HARNESS_TRACE_DIR, or <data>/traces for a program with its own rows (without one a turn's trace is `trace_not_configured`)
test.each([
  { name: "<data>/traces by default", args: [] as string[], env: {}, folder: "traces" },
  { name: "the environment names it", args: [] as string[], env: { AGENT_HARNESS_TRACE_DIR: "@/from-env" }, folder: "from-env" },
  { name: "the flag wins over the environment", args: ["--trace", "@/from-flag"], env: { AGENT_HARNESS_TRACE_DIR: "@/from-env" }, folder: "from-flag" },
])("a turn is traced: $name", async ({ args, env, folder }) => {
  const data = mkdtempSync(join(tmpdir(), "serve-trace-"));
  dirs.push(data);
  const at = (value: string): string => value.replace("@", data.replaceAll("\\", "/"));
  const started = await serve(["--data", data, "--port", "0", ...args.map(at)], { AGENT_HARNESS_LAUNCH_TOKEN: "launch-token-for-the-test", ...Object.fromEntries(Object.entries(env).map(([name, value]) => [name, at(value)])) }, () => undefined, {
    defaultAgentModel: "fake:scripted",
    defaultPlugins: (dir) => consumerRows(dir) as never,
  });
  if (started === null) {
    throw new Error("serve did not start");
  }
  results.push(started);
  const caller = AiCallerSchema.parse({ id: "ann" });
  const { session } = await started.host.createSession({ caller });
  const { turn } = await started.host.generate({ caller, sessionId: session.id, message: "hi" });
  expect((await started.host.getTurnTrace({ caller, sessionId: session.id, turnId: turn.id })).spans.length).toBeGreaterThan(0);
  expect(existsSync(join(data, folder))).toBe(true);
});

// the working folders of the sessions: --workspaces, AGENT_HARNESS_WORKSPACES_DIR, and a row that names neither (the desktop's `options: {}`)
test.each([
  { name: "the flag", args: ["--workspaces", "@/from-flag"], env: {}, folder: "from-flag" },
  { name: "the environment", args: [] as string[], env: { AGENT_HARNESS_WORKSPACES_DIR: "@/from-env" }, folder: "from-env" },
  { name: "the flag wins over the environment", args: ["--workspaces", "@/from-flag"], env: { AGENT_HARNESS_WORKSPACES_DIR: "@/from-env" }, folder: "from-flag" },
])("a session's working folder is under the base: $name", async ({ args, env, folder }) => {
  const data = mkdtempSync(join(tmpdir(), "serve-workspaces-"));
  dirs.push(data);
  const at = (value: string): string => value.replace("@", data.replaceAll("\\", "/"));
  const rows = consumerRows(data).map((row) => (row["id"] === "builtin" ? { ...row, options: {} } : row));
  const started = await serve(["--data", data, "--port", "0", ...args.map(at)], { AGENT_HARNESS_LAUNCH_TOKEN: "launch-token-for-the-test", ...Object.fromEntries(Object.entries(env).map(([name, value]) => [name, at(value)])) }, () => undefined, {
    defaultAgentModel: "fake:scripted",
    defaultPlugins: () => rows as never,
  });
  if (started === null) {
    throw new Error("serve did not start");
  }
  results.push(started);
  const caller = AiCallerSchema.parse({ id: "ann" });
  const { session } = await started.host.createSession({ caller });
  const where = await started.host.sessionWorkspace({ caller, sessionId: session.id });
  expect(where).toEqual({ path: join(data, folder, session.id), exists: false });
});

test("the server runs the pending turns the engine starts (a delegate's result delivered to its chat)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "serve-turns-"));
  dirs.push(dir);
  const started = await serve(["--data", dir, "--port", "0"], { AGENT_HARNESS_LAUNCH_TOKEN: "launch-token-for-the-test" }, () => undefined, {
    defaultAgentModel: "fake:scripted",
    defaultPlugins: (data) => consumerRows(data) as never,
  });
  if (started === null) {
    throw new Error("serve did not start");
  }
  results.push(started);
  expect(started.host.describe().loops).toContain("turns");
});
