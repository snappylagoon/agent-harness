import { afterAll, afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BuiltinTool, PROCESS_TOOLS } from "@agent-harness/agent/tools/BuiltinNames";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import type { BuiltinRuntime } from "@agent-harness/agent/tools/Builtin";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import { PROCESS_NAME_PREFIX } from "@agent-harness/agent/tools/Processes";
import { sessionWorkspaces } from "@agent-harness/agent/tools/Workspaces";

// The process tools: a process that outlives the call, is stopped by closing stdin, then by killing its tree, and belongs to its session.
// Each test starts real bun processes (a cold start takes seconds on Windows), and `until` waits up to 15 s: the ceiling must be larger.
setDefaultTimeout(60_000);

const A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const base = mkdtempSync(join(tmpdir(), "ah-proc-"));
const slashed = (path: string): string => path.replaceAll("\\", "/");

const ECHO = `process.stdin.on("data", (d) => console.log("got:" + String(d).trim()));
process.stdin.on("end", () => { console.log("bye"); process.exit(0); });
console.log("ready");
setInterval(() => {}, 1000);`;
const SLEEPER = `setInterval(() => {}, 1000);`;
// ignores its stdin, and starts a child that does the same: both must die
const STUBBORN = `const child = Bun.spawn(["bun", ${JSON.stringify(slashed(join(base, "sleeper.ts")))}], { stdio: ["ignore", "ignore", "ignore"] });
console.log("child:" + child.pid);
console.log("ready");
setInterval(() => {}, 1000);`;

writeFileSync(join(base, "echo.ts"), ECHO);
writeFileSync(join(base, "sleeper.ts"), SLEEPER);
writeFileSync(join(base, "stubborn.ts"), STUBBORN);

const runtimes: BuiltinRuntime[] = [];
function runtime(): BuiltinRuntime {
  const made = builtinTools(sessionWorkspaces({ option: join(base, "work"), fallback: "unused" }), { tools: PROCESS_TOOLS });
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

async function until(what: string, check: () => boolean): Promise<void> {
  const deadline = Date.now() + 15_000;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`STALE: ${what}`);
    }
    await new Promise((done) => setTimeout(done, 50));
  }
}

const logOf = (file: string): string => {
  try {
    return readFileSync(file, "utf-8");
  } catch {
    return "";
  }
};
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

type Started = { id: string; pid: number; logFile: string; name: string };
async function start(rt: BuiltinRuntime, script: string, extra: Record<string, unknown> = {}, session: string = A): Promise<Started> {
  mkdirSync(join(base, "work"), { recursive: true });
  const started = JSON.parse(await call(rt, BuiltinTool.ProcessStart, { command: `bun "${slashed(join(base, script))}"`, ...extra }, session)) as Started;
  await until("the process printed ready", () => logOf(started.logFile).includes("ready"));
  return started;
}

describe("process tools", () => {
  test("a process outlives the call, is listed, and its status shows the log", async () => {
    const rt = runtime();
    const one = await start(rt, "echo.ts");
    expect(one.name).toBe(`${PROCESS_NAME_PREFIX}${one.id}`);
    expect(one.pid).toBeGreaterThan(0);
    const listed = JSON.parse(await call(rt, BuiltinTool.ProcessList, {})) as { id: string; state: string }[];
    expect(listed.map((p) => [p.id, p.state])).toEqual([[one.id, "running"]]);
    const status = JSON.parse(await call(rt, BuiltinTool.ProcessStatus, { id: one.id })) as { state: string; lastLines: string[] };
    expect(status.state).toBe("running");
    expect(status.lastLines).toContain("ready");
  });

  test("a name given is kept", async () => {
    const one = await start(runtime(), "echo.ts", { name: "my-server" });
    expect(one.name).toBe("my-server");
  });

  test("stop closes stdin first: the process ends by itself, unkilled", async () => {
    const rt = runtime();
    const one = await start(rt, "echo.ts");
    const stopped = JSON.parse(await call(rt, BuiltinTool.ProcessStop, { id: one.id, grace_seconds: 20 })) as { exited: boolean; killed: boolean; exitCode: number };
    expect(stopped).toMatchObject({ id: one.id, exited: true, killed: false, exitCode: 0 });
    expect(logOf(one.logFile)).toContain("bye");
  });

  test("a process that ignores stdin is killed after the grace period, with the child it started", async () => {
    const rt = runtime();
    const one = await start(rt, "stubborn.ts");
    await until("the child pid is in the log", () => /child:\d+/.test(logOf(one.logFile)));
    const child = Number(/child:(\d+)/.exec(logOf(one.logFile))?.[1]);
    expect(alive(child)).toBe(true);
    const stopped = JSON.parse(await call(rt, BuiltinTool.ProcessStop, { id: one.id, grace_seconds: 1 })) as { exited: boolean; killed: boolean };
    expect(stopped).toMatchObject({ exited: true, killed: true });
    await until("the child is gone", () => !alive(child));
  });

});

describe("process scope and refusals", () => {
  test("another session neither sees nor stops a process; endSession and aclose kill", async () => {
    const rt = runtime();
    const one = await start(rt, "echo.ts", {}, A);
    const other = await start(rt, "echo.ts", {}, B);
    expect(JSON.parse(await call(rt, BuiltinTool.ProcessList, {}, B)) as unknown[]).toHaveLength(1);
    expect(await call(rt, BuiltinTool.ProcessStop, { id: one.id }, B)).toStartWith("not_found:");
    expect(await call(rt, BuiltinTool.ProcessStatus, { id: one.id }, B)).toStartWith("not_found:");
    await rt.processes.endSession(A);
    await until("session A's process is gone", () => !alive(one.pid));
    expect(alive(other.pid)).toBe(true);
    await rt.aclose();
    await until("session B's process is gone", () => !alive(other.pid));
  });

  test.each([
    ["a credential name", { ANTHROPIC_API_KEY: "x" }],
    ["a name of the harness", { AGENT_HARNESS_MASTER_KEY: "x" }],
    ["a name that is not one", { "A B": "x" }],
  ])("refuses env with %s", async (_what, env) => {
    expect(await call(runtime(), BuiltinTool.ProcessStart, { command: "echo hi", env })).toStartWith("env_not_allowed:");
  });
});
