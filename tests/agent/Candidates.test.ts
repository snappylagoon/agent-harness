import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

import { BuiltinTool, CANDIDATE_TOOLS } from "@agent-harness/agent/tools/BuiltinNames";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import type { BuiltinRuntime } from "@agent-harness/agent/tools/Builtin";
import { requestOf, routeOfMethod } from "@agent-harness/agent/tools/Candidates";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import { sessionWorkspaces } from "@agent-harness/agent/tools/Workspaces";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

const API_SRC = `apps/${HARNESS_NAME}-api/src`;

// The candidate tools: a copy of the program started from a checkout, in a temp folder of its own, called with its own token, stopped by the session.
// The program is a tiny fake (it prints the `listening` line, answers /healthz and two routes, ends when its stdin closes).

const A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const base = mkdtempSync(join(tmpdir(), "ah-cand-"));
const repo = join(base, "repo");
const tmpBase = join(base, "tmp");
const live = join(base, "live");
const slashed = (path: string): string => path.replaceAll("\\", "/");

const FAKE = `const [mode, sha, data] = process.argv.slice(2);
const token = process.env.AGENT_HARNESS_LAUNCH_TOKEN;
const { mkdirSync } = require("node:fs");
mkdirSync(data, { recursive: true });
process.stdin.on("data", () => {});
process.stdin.on("end", () => process.exit(0));
if (mode === "hang") { setInterval(() => {}, 1000); } else {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/healthz") return Response.json({ status: "ok", version: "0", build_id: mode === "wrong" ? "0000000" : sha + "-dirty" });
      if (request.headers.get("authorization") !== "Bearer " + token) return Response.json({ ok: false, error: { code: "unauthenticated" } }, { status: 401 });
      const body = request.method === "GET" ? null : await request.json();
      return Response.json({ ok: true, data: { verb: request.method, path: url.pathname, query: url.search, body, header: request.headers.get("authorization") } });
    },
  });
  console.log(JSON.stringify({ event: "listening", port: server.port, url: "http://127.0.0.1:" + server.port }));
}`;
const TABLE = {
  paths: {
    "/api/v1/harness/sessions": { post: { "x-method": "sessions.create" }, get: { "x-method": "sessions.list" } },
    "/api/v1/harness/sessions/{session_id}": { get: { "x-method": "sessions.get" } },
    "/api/v1/harness/shutdown": { post: { "x-method": null } },
  },
};

let sha = "";
beforeAll(() => {
  mkdirSync(join(repo, API_SRC), { recursive: true });
  mkdirSync(join(repo, "packages/protocol/generated"), { recursive: true });
  writeFileSync(join(repo, `${API_SRC}/Sidecar.ts`), "");
  writeFileSync(join(repo, "packages/protocol/generated/openapi.json"), JSON.stringify(TABLE));
  writeFileSync(join(base, "fake.ts"), FAKE);
  const git = (...args: string[]): string => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: repo, encoding: "utf8" }).stdout.trim();
  git("init", "-q");
  git("add", "-A");
  git("commit", "-q", "-m", "x");
  sha = git("rev-parse", "HEAD");
});

const runtimes: BuiltinRuntime[] = [];
function runtime(mode: string, extra: { listenTimeoutMs?: number } = {}): BuiltinRuntime {
  const made = builtinTools(sessionWorkspaces({ folder: () => repo, fallback: "unused" }), {
    tools: [...CANDIDATE_TOOLS, BuiltinTool.LogRead],
    candidates: { launcher: ({ dataDir }) => `bun "${slashed(join(base, "fake.ts"))}" ${mode} ${sha} "${slashed(dataDir)}"`, tmpBase, liveRoot: live, healthTimeoutMs: 15_000, listenTimeoutMs: 15_000, ...extra },
  });
  runtimes.push(made);
  return made;
}
afterEach(async () => {
  await Promise.all(runtimes.splice(0).map((one) => one.aclose()));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

async function call(rt: BuiltinRuntime, tool: string, input: Record<string, unknown>, session: string = A): Promise<string> {
  const outcome = await rt.invoke(AiToolInvocationSchema.parse({ callId: "c", tool, input, enabled: aiToolListOf([tool]), conversationId: session }));
  return outcome.kind === "completed" ? outcome.output : outcome.kind === "failed" ? `${outcome.error.code}: ${outcome.error.message}` : outcome.kind;
}

async function started(rt: BuiltinRuntime): Promise<{ id: string; url: string; port: number; dataDir: string; logFile: string; buildId: string }> {
  return JSON.parse(await call(rt, BuiltinTool.CandidateStart, {}));
}

describe("candidate_start", () => {
  test("boots in a temp folder of its own and never shows the token", async () => {
    const rt = runtime("ok");
    const text = await call(rt, BuiltinTool.CandidateStart, {});
    expect(text).not.toContain("agha_launch_");
    const one = JSON.parse(text);
    expect(one.buildId).toBe(`${sha}-dirty`);
    expect(slashed(one.dataDir).startsWith(slashed(tmpBase))).toBe(true);
    expect(existsSync(one.dataDir)).toBe(true);
    expect(slashed(one.dataDir)).not.toBe(slashed(join(live, "data")));
    expect(one.port).not.toBe(Number(process.env["AGENT_HARNESS_PORT"] ?? 0));
    const status = JSON.parse(await call(rt, BuiltinTool.CandidateStatus, { id: one.id }));
    expect(status).toMatchObject({ state: "running", healthy: true });
    expect(JSON.stringify(status)).not.toContain("agha_launch_");
    expect(await call(rt, BuiltinTool.CandidateLogs, { id: one.id, tail: 5 })).toContain('"event":"listening"');
  }, 30_000);

  test("a build id that is not the worktree's stops the candidate", async () => {
    const rt = runtime("wrong");
    const text = await call(rt, BuiltinTool.CandidateStart, {});
    expect(text).toContain("build_id_mismatch");
    expect(text).toContain(sha);
    expect(text).toContain("0000000");
    expect(rt.processes.list(A).map((one) => one.state)).toEqual(["exited"]);
  }, 30_000);

  test("no listening line in time fails as STALE and kills the process", async () => {
    const rt = runtime("hang", { listenTimeoutMs: 1_500 });
    const text = await call(rt, BuiltinTool.CandidateStart, {});
    expect(text).toContain("candidate_timeout");
    expect(text).toContain("STALE");
    expect(rt.processes.list(A).map((one) => one.state)).toEqual(["exited"]);
  }, 30_000);
});

describe("candidate_call", () => {
  test("sends the token to the candidate only and never shows it", async () => {
    const rt = runtime("ok");
    const one = await started(rt);
    const post = await call(rt, BuiltinTool.CandidateCall, { id: one.id, method: "sessions.create", params: { agent_ref: "x" } });
    expect(post).toContain("HTTP 200 POST /api/v1/harness/sessions");
    expect(post).toContain('"agent_ref": "x"');
    expect(post).toContain("Bearer [token]");
    expect(post).not.toContain("agha_launch_");
    const get = await call(rt, BuiltinTool.CandidateCall, { id: one.id, method: "sessions.get", params: { session_id: "s 1", extra: 2 } });
    expect(get).toContain('"path": "/api/v1/harness/sessions/s%201"');
    expect(get).toContain('"query": "?extra=2"');
  }, 30_000);

  test.each([
    ["an unknown id", A, "nope", "sessions.create", "not_found"],
    ["another session", B, "", "sessions.create", "not_found"],
    ["an unknown method", A, "", "sessions.nope", "unknown_method"],
    ["a shutdown", A, "", "harness.shutdown", "use_candidate_stop"],
    ["a missing path param", A, "", "sessions.get", "missing_param"],
  ])("refuses %s", async (_name, session, id, method, code) => {
    const rt = runtime("ok");
    const one = await started(rt);
    expect(await call(rt, BuiltinTool.CandidateCall, { id: id === "" ? one.id : id, method }, session)).toStartWith(`${code}:`);
  }, 30_000);
});

describe("ending a candidate", () => {
  test("candidate_stop removes its data folder, keeps the log, and a second stop is harmless", async () => {
    const rt = runtime("ok");
    const one = await started(rt);
    const first = JSON.parse(await call(rt, BuiltinTool.CandidateStop, { id: one.id, grace_seconds: 10 }));
    expect(first).toMatchObject({ stopped: true, exited: true });
    expect(existsSync(one.dataDir)).toBe(false);
    expect(existsSync(one.logFile)).toBe(true);
    expect(JSON.parse(await call(rt, BuiltinTool.CandidateStop, { id: one.id }))).toMatchObject({ stopped: true, exited: true });
  }, 30_000);

  test("closing the runtime and ending the session kill it", async () => {
    const rt = runtime("ok");
    const one = await started(rt);
    await rt.candidates.endSession(A);
    expect(rt.processes.list(A).map((p) => p.state)).toEqual(["exited"]);
    expect(existsSync(one.dataDir)).toBe(false);
    const other = await started(rt);
    await rt.aclose();
    expect(existsSync(other.dataDir)).toBe(false);
  }, 30_000);
});

describe("method to route", () => {
  test.each<[string, string | null, string | null]>([
    ["sessions.create", "POST", "/api/v1/harness/sessions"],
    ["sessions.get", "GET", "/api/v1/harness/sessions/{session_id}"],
    ["sessions.nope", null, null],
    ["", null, null],
  ])("%s", (method, verb, route) => {
    expect(routeOfMethod(TABLE, method)).toEqual(verb === null || route === null ? null : { verb, route });
  });

  test.each([
    ["GET", "/a/{id}", { id: "x", n: 1, tags: ["p", "q"] }, "/a/x", "?n=1&tags=p&tags=q", null],
    ["DELETE", "/a", { n: 1 }, "/a", "?n=1", null],
    ["POST", "/a/{id}", { id: "x", n: 1 }, "/a/x", "", '{"n":1}'],
  ])("%s %s", (verb, route, params, path, query, body) => {
    expect(requestOf(verb, route, params)).toEqual({ path, query, body });
  });
});

describe("candidate_view", () => {
  test("a handle of another session is not_found", async () => {
    const rt = runtime("ok");
    const one = await started(rt);
    expect(await call(rt, BuiltinTool.CandidateView, { id: one.id }, B)).toContain("not_found");
  }, 30_000);
});
