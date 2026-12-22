import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { AiToolInvocationSchema, aiToolListOf } from "@agent-harness/agent/tools/Contract";
import type { AiToolOutcome } from "@agent-harness/agent/tools/Contract";
import { SEARCH_FOREIGN_INPUT } from "@agent-harness/agent/tools/FileSearch";
import { dropTolerated } from "@agent-harness/agent/tools/Local";
import type { LocalRuntime } from "@agent-harness/agent/tools/Local";

import { FILES } from "../support/FileTools";

let root: string;
let runtime: LocalRuntime;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "ah-tolerance-"));
  writeFileSync(join(root, "a.txt"), "hello\n");
  runtime = builtinTools(root, { tools: FILES });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

async function call(tool: string, input: Record<string, unknown>): Promise<AiToolOutcome> {
  return await runtime.invoke(AiToolInvocationSchema.parse({ callId: "c1", tool, input, enabled: aiToolListOf([tool]) }));
}
const textOf = (outcome: AiToolOutcome): string => (outcome.kind === "completed" ? outcome.output : "");
const codeOf = (outcome: AiToolOutcome): string => (outcome.kind === "failed" ? outcome.error.code : outcome.kind);

const valid = { grep: { pattern: "hello" }, glob: { pattern: "*.txt" } } as const;
const names = Object.entries(SEARCH_FOREIGN_INPUT);
const cases = (["grep", "glob"] as const).flatMap((tool) => names.map(([name, reason]) => [tool, name, reason] as const));

describe("grep and glob tolerate known foreign names", () => {
  test.each(cases)("%s drops %s and says why", async (tool, name, reason) => {
    const outcome = await call(tool, { ...valid[tool], [name]: true });
    expect(outcome.kind).toBe("completed");
    expect(textOf(outcome).split("\n")[0]).toBe(`ignored input: ${name} (${reason})`);
  });

  test.each(["grep", "glob"] as const)("%s: two foreign names give one notice line naming both", async (tool) => {
    const lines = textOf(await call(tool, { ...valid[tool], include: "*.ts", n: true })).split("\n");
    expect(lines[0]).toBe("ignored input: include, n (use glob; line numbers are always shown)");
    expect(lines.filter((line) => line.startsWith("ignored input"))).toHaveLength(1);
  });

  test.each(["grep", "glob"] as const)("%s still refuses an unknown name", async (tool) => {
    expect(codeOf(await call(tool, { ...valid[tool], bogus: 1 }))).toBe("invalid_input");
  });

  test.each(["grep", "glob"] as const)("%s with only valid arguments has no notice", async (tool) => {
    expect(textOf(await call(tool, valid[tool]))).not.toContain("ignored input");
  });

  test("a declared argument is never dropped", async () => {
    const outcome = await call("grep", { pattern: "hello", path: ".", glob: "*.txt", output: "files" });
    expect(textOf(outcome)).toBe("a.txt");
  });

  test("a tool without tolerated names still refuses a foreign name", async () => {
    expect(codeOf(await call("file_write", { op: "write", path: "b.txt", content: "x", recursive: true }))).toBe("invalid_input");
  });
});

describe("dropTolerated", () => {
  test("a name declared in the shape is kept", () => {
    expect(dropTolerated({ type: 1 }, { type: "x" }, { type: true })).toEqual({ kept: { type: 1 }, notice: null });
  });
});
