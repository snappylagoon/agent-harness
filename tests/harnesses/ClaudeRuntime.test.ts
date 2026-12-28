import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { launchable } from "@agent-harness/agent";
import { claudeCliRuntime } from "@agent-harness/harnesses";

const made: string[] = [];
afterEach(() => made.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "agh-claude-"));
  made.push(dir);
  return dir;
}

function put(folder: string, name: string, text = ""): string {
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, name), text);
  return join(folder, name);
}

describe.skipIf(process.platform !== "win32")("finding claude on Windows", () => {
  test.each([
    { where: "the native installer's folder", parts: [".local", "bin"] },
    { where: "the npm global folder", parts: ["AppData", "Roaming", "npm"] },
  ])("it is found in $where with no PATH at all", ({ parts }) => {
    const root = home();
    const exe = put(join(root, ...parts), "claude.exe");
    expect(claudeCliRuntime({ USERPROFILE: root }, "win32").command).toEqual([exe]);
  });

  test("an npm shim that starts a native program launches that program", () => {
    const shim = put(home(), "claude.cmd", '@ECHO off\r\n"%dp0%\\node_modules\\pkg\\bin\\claude.exe"   %*\r\n');
    expect(launchable(shim, ["--version"])).toEqual({ command: resolve(shim, "..", "node_modules", "pkg", "bin", "claude.exe"), args: ["--version"] });
  });

  test("a machine without it has no command", () => {
    expect(claudeCliRuntime({ USERPROFILE: home() }, "win32").command).toBeNull();
  });
});
