import { afterEach, expect, describe, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

import { CommandsHookState, locateCommandsHook } from "../../packages/harnesses/src/claude/CommandsHook";

const made: string[] = [];
afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));
const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "agh-hook-"));
  made.push(dir);
  return dir;
};

describe("the command-rules hook in a bundle", () => {
  test("a script bundle finds CommandsHook.js beside its entry", () => {
    const dir = home();
    writeFileSync(join(dir, "CommandsHook.js"), "");
    const found = locateCommandsHook({ from: pathToFileURL(join(dir, "engine.js")).href, env: {}, source: join(dir, "absent.ts") });
    expect(found).toEqual({ state: CommandsHookState.Ready, path: join(dir, "CommandsHook.js") });
  });

  test("AGENT_HARNESS_WORKER_COMMANDS_HOOK overrides the place", () => {
    const dir = home();
    writeFileSync(join(dir, "elsewhere.js"), "");
    const found = locateCommandsHook({ from: pathToFileURL(join(dir, "engine.js")).href, env: { AGENT_HARNESS_WORKER_COMMANDS_HOOK: join(dir, "elsewhere.js") } });
    expect(found).toEqual({ state: CommandsHookState.Ready, path: join(dir, "elsewhere.js") });
  });

  test("a compiled executable cannot run it, and says why", () => {
    const found = locateCommandsHook({ from: "file:///$bunfs/root/agha.exe", env: {}, source: "missing.ts" });
    expect(found.state).toBe(CommandsHookState.Missing);
  });

  test("from the sources it is the source file", () => {
    expect(locateCommandsHook().state).toBe(CommandsHookState.Ready);
  });
});
