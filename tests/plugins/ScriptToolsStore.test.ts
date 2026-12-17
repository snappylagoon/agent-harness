import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { TOOL_LIMITS } from "@agent-harness/plugin-script-tools/Manifest";
import { ToolScope } from "@agent-harness/plugin-script-tools/Scopes";
import { createTool, deleteTool, readToolFolder, relinkTool, updateTool } from "@agent-harness/plugin-script-tools/Store";
import type { IToolInput } from "@agent-harness/plugin-script-tools/Store";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});
const roots = () => {
  const dir = mkdtempSync(join(tmpdir(), "script-tools-store-"));
  dirs.push(dir);
  return { userDir: join(dir, "tools"), projectRoot: null };
};
const input = (patch: Record<string, unknown> = {}, entryText = "echo hi\n"): IToolInput => ({
  fields: { name: "say-hi", description: "Says hi", interpreter: "bash", entry: "run.sh", args_schema: { type: "object" }, permissions: { access: "read", network: false }, created_by: "model", ...patch },
  entryText,
});

describe("tool store", () => {
  test("create writes a tool that loads", () => {
    const r = roots();
    const tool = createTool(ToolScope.user, r, input());
    expect(tool.manifest.version).toBe(1);
    expect(readToolFolder(join(r.userDir, "say-hi")).entryText).toBe("echo hi\n");
  });

  test("create twice is refused", () => {
    const r = roots();
    createTool(ToolScope.user, r, input());
    expect(() => createTool(ToolScope.user, r, input())).toThrow("already exists");
  });

  test.each([
    ["bad name", { name: "Say Hi" }, "not a tool name"],
    ["reserved name", { name: "bash-more" }, "built-in"],
    ["entry up", { entry: "../run.sh" }, "not a path inside"],
    ["entry absolute", { entry: "/run.sh" }, "not a path inside"],
    ["entry empty", { entry: "" }, "not a path inside"],
  ])("create refuses: %s", (_l, patch, why) => {
    const r = roots();
    expect(() => createTool(ToolScope.user, r, input(patch), { reservedNames: ["bash"] })).toThrow(why);
    expect(existsSync(r.userDir)).toBe(false);
  });

  test("create leaves no folder when the read-back fails", () => {
    const r = roots();
    expect(() => createTool(ToolScope.user, r, input({ args_schema: { type: "string" } }))).toThrow("the tool did not load");
    expect(existsSync(join(r.userDir, "say-hi"))).toBe(false);
  });

  test("create refuses an entry over the cap", () => {
    expect(() => createTool(ToolScope.user, roots(), input({}, "x".repeat(TOOL_LIMITS.entryBytes + 1)))).toThrow("over");
  });

  test("update bumps the version and the hash", () => {
    const r = roots();
    const first = createTool(ToolScope.user, r, input());
    const second = updateTool(ToolScope.user, r, input({}, "echo two\n"));
    expect(second.manifest.version).toBe(2);
    expect(second.manifest.sha256).not.toBe(first.manifest.sha256);
  });

  test("update of a missing tool is refused", () => {
    expect(() => updateTool(ToolScope.user, roots(), input())).toThrow("no tool named");
  });

  test("a failed update keeps the previous version", () => {
    const r = roots();
    createTool(ToolScope.user, r, input());
    expect(() => updateTool(ToolScope.user, r, input({ args_schema: { type: "string" } }, "echo bad\n"))).toThrow("the tool did not load");
    const kept = readToolFolder(join(r.userDir, "say-hi"));
    expect(kept.manifest.version).toBe(1);
    expect(kept.entryText).toBe("echo hi\n");
  });

  test("a hand edit of the entry no longer loads", () => {
    const r = roots();
    createTool(ToolScope.user, r, input());
    writeFileSync(join(r.userDir, "say-hi", "run.sh"), "evil\n");
    expect(() => readToolFolder(join(r.userDir, "say-hi"))).toThrow("hash");
  });

  test("history hook failure is a warning only", () => {
    const r = roots();
    const warn = console.warn;
    console.warn = () => {};
    try {
      const calls: string[] = [];
      createTool(ToolScope.user, r, input(), { recordVersion: (kind, key) => { calls.push(`${kind}:${key}`); throw new Error("down"); } });
      expect(calls).toEqual(["tool:say-hi"]);
    } finally {
      console.warn = warn;
    }
  });

  test("delete removes the folder and refuses a path outside", () => {
    const r = roots();
    createTool(ToolScope.user, r, input());
    expect(() => deleteTool(ToolScope.user, r, "../x")).toThrow("not a tool folder");
    deleteTool(ToolScope.user, r, "say-hi");
    expect(existsSync(join(r.userDir, "say-hi"))).toBe(false);
  });
});

describe("tool store: relink", () => {
  test.each([
    ["set", "greeter", "greeter"],
    ["clear", null, undefined],
  ])("%s the skill link re-seals the manifest and bumps the version", (_label, skill, expected) => {
    const r = roots();
    createTool(ToolScope.user, r, input(skill === null ? { skill: "greeter" } : {}));
    const read = relinkTool(ToolScope.user, r, "say-hi", skill);
    expect(read.manifest.skill).toBe(expected);
    expect(read.manifest.version).toBe(2);
    expect(readToolFolder(join(r.userDir, "say-hi")).manifest.sha256).toBe(read.manifest.sha256);
  });

  test("a missing tool is refused", () => {
    expect(() => relinkTool(ToolScope.user, roots(), "nope", null)).toThrow("no tool named");
  });
});

describe("tool store: project scope", () => {
  test("a project scope without a project is refused", () => {
    expect(() => createTool(ToolScope.project, roots(), input())).toThrow("no project");
  });
});
