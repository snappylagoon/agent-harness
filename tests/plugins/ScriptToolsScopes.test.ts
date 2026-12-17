import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ToolScope, listTools, toolsDirOf } from "@agent-harness/plugin-script-tools/Scopes";
import { createTool } from "@agent-harness/plugin-script-tools/Store";
import type { IToolInput } from "@agent-harness/plugin-script-tools/Store";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

const STATE_FOLDER = `.${HARNESS_NAME}`;

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});
const roots = (withProject: boolean) => {
  const dir = mkdtempSync(join(tmpdir(), "script-tools-scopes-"));
  dirs.push(dir);
  return { userDir: join(dir, "tools"), projectRoot: withProject ? join(dir, "project") : null };
};
const input = (name: string, text = "echo hi\n"): IToolInput => ({
  fields: { name, description: "d", interpreter: "bash", entry: "run.sh", args_schema: { type: "object" }, permissions: { access: "read", network: false }, created_by: "model" },
  entryText: text,
});

describe("tool scopes", () => {
  test("the project folder is under the state folder tools", () => {
    const r = roots(true);
    expect(toolsDirOf(ToolScope.project, r)).toBe(join(r.projectRoot as string, STATE_FOLDER, "tools"));
  });

  test("the project scope without a root is refused", () => {
    expect(() => toolsDirOf(ToolScope.project, roots(false))).toThrow("no project");
  });

  test("user tools only, and project tools only", () => {
    const r = roots(true);
    createTool(ToolScope.user, r, input("from-user"));
    createTool(ToolScope.project, r, input("from-project"));
    const listing = listTools(r);
    expect(listing.tools.map((t) => `${t.scope}:${t.name}`)).toEqual(["project:from-project", "user:from-user"]);
    expect(listTools({ ...r, projectRoot: null }).tools.map((t) => t.name)).toEqual(["from-user"]);
  });

  test("the project tool wins over a user tool of the same name, with a warning", () => {
    const r = roots(true);
    createTool(ToolScope.user, r, input("same"));
    const projectDir = toolsDirOf(ToolScope.project, r);
    // the writer refuses a taken name in any scope, so the project copy is put in place by hand: copy the user folder
    mkdirSync(projectDir, { recursive: true });
    cpSync(join(r.userDir, "same"), join(projectDir, "same"), { recursive: true });
    const listing = listTools(r);
    expect(listing.tools).toHaveLength(1);
    expect(listing.tools[0]?.scope).toBe(ToolScope.project);
    expect(listing.warnings[0]).toContain("same");
  });

  test("a broken folder is listed with its error", () => {
    const r = roots(false);
    mkdirSync(join(r.userDir, "broken"), { recursive: true });
    writeFileSync(join(r.userDir, "broken", "tool.json"), "{");
    const listing = listTools(r);
    expect(listing.tools[0]?.tool).toBeNull();
    expect(listing.tools[0]?.error).toContain("not JSON");
  });
});
