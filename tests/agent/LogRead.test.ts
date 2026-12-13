import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { BuiltinTool } from "@agent-harness/agent/tools/BuiltinNames";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import type { BuiltinRuntime } from "@agent-harness/agent/tools/Builtin";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import { sessionWorkspaces } from "@agent-harness/agent/tools/Workspaces";

// `log_read`: the tail, a page from an offset, the level and time filters, and which files it may read.

const SESSION = "cccccccccccccccccccccccccccccccc";
const base = mkdtempSync(join(tmpdir(), "ah-log-"));
const work = join(base, "work", "cccccccc-cccc-cccc-cccc-cccccccccccc");
const outside = join(base, "outside.log");

const LINES = [
  "2026-01-01T10:00:00Z INFO boot",
  "2026-01-01T10:01:00Z DEBUG detail",
  "2026-01-01T10:02:00Z WARN slow",
  "2026-01-01T10:03:00Z ERROR failed",
  "    at stack line (no time, no level)",
  '{"time":"2026-01-01T10:04:00Z","level":"info","msg":"json"}',
  "2026-01-01T10:05:00Z [ERROR] bracket",
];

const rt: BuiltinRuntime = builtinTools(sessionWorkspaces({ option: join(base, "work"), fallback: "unused" }), { tools: [BuiltinTool.LogRead, BuiltinTool.ProcessStart] });

async function read(input: Record<string, unknown>): Promise<string> {
  const outcome = await rt.invoke(AiToolInvocationSchema.parse({ callId: "c", tool: BuiltinTool.LogRead, input, enabled: aiToolListOf([BuiltinTool.LogRead]), conversationId: SESSION }));
  return outcome.kind === "completed" ? outcome.output : outcome.kind === "failed" ? `${outcome.error.code}: ${outcome.error.message}` : outcome.kind;
}
const body = (text: string): string[] => text.split("\n").slice(0, -1);

beforeAll(() => {
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "app.log"), `${LINES.join("\n")}\n`);
  writeFileSync(join(work, ".env"), "A=1\n");
  writeFileSync(outside, "outside\n");
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("log_read", () => {
  test("tail returns the last lines and the size as next_offset", async () => {
    const text = await read({ path: "app.log", tail: 2 });
    expect(body(text)).toEqual([LINES[5] as string, LINES[6] as string]);
    expect(text).toMatch(/\[next_offset: \d+\]$/);
  });

  test.each([
    ["warn and above, a stack line takes the level before it", { level: "warn" }, [2, 3, 4, 6]],
    ["error only", { level: "error" }, [3, 4, 6]],
    ["from a time on", { since: "2026-01-01T10:03:00Z" }, [3, 4, 5, 6]],
    ["up to a time (a line without time takes the one before it)", { until: "2026-01-01T10:01:30Z" }, [0, 1]],
    ["a window", { since: "2026-01-01T10:02:00Z", until: "2026-01-01T10:03:30Z" }, [2, 3, 4]],
  ])("filters: %s", async (_what, filter, expected) => {
    expect(body(await read({ path: "app.log", ...filter }))).toEqual(expected.map((index) => LINES[index] as string));
  });

  test("pages from an offset with next_offset until the end", async () => {
    const first = await read({ path: "app.log", offset: 0, limit: 3 });
    expect(body(first)).toEqual(LINES.slice(0, 3));
    const next = Number(/next_offset: (\d+)/.exec(first)?.[1]);
    expect(next).toBe(Buffer.byteLength(`${LINES.slice(0, 3).join("\n")}\n`));
    const rest = await read({ path: "app.log", offset: next, limit: 50 });
    expect(body(rest)).toEqual(LINES.slice(3));
    expect(rest).toContain(`[next_offset: ${Buffer.byteLength(`${LINES.join("\n")}\n`)}]`);
  });

  test.each([
    ["a file outside the granted folders", outside, "outside_root:"],
    ["a file of secrets", ".env", "secret_path:"],
    ["a folder", ".", "not_a_file:"],
    ["a bad time", "app.log", "bad_time:"],
  ])("refuses %s", async (_what, path, code) => {
    expect(await read({ path, ...(code === "bad_time:" ? { since: "yesterday-ish" } : {}) })).toStartWith(code);
  });

  test("the log file of a process of this runtime is readable even outside the granted folders", async () => {
    const log = join(base, "elsewhere", "proc.log");
    mkdirSync(join(base, "elsewhere"), { recursive: true });
    writeFileSync(log, "from a process\n");
    expect(await read({ path: log })).toStartWith("outside_root:");
    rt.processes.adopt(log);
    expect(body(await read({ path: log }))).toEqual(["from a process"]);
  });
});
