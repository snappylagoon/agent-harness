import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { desktopExe } from "../e2e/support/Desktop";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function targetWith(...kinds: string[]): string {
  const target = mkdtempSync(join(tmpdir(), "agh-desktop-exe-"));
  dirs.push(target);
  for (const kind of kinds) {
    mkdirSync(join(target, kind), { recursive: true });
    writeFileSync(join(target, kind, `${HARNESS_NAME}-app.exe`), "");
  }
  return target;
}

const exe = (target: string, kind: string): string => join(target, kind, `${HARNESS_NAME}-app.exe`);

// A `tauri dev` run leaves a debug exe that loads http://localhost:1420 (no embedded UI): it must never win over a packaged release exe.
test("the release exe wins over a debug exe", () => {
  const target = targetWith("debug", "release");
  expect(desktopExe(target)).toBe(exe(target, "release"));
});

test("a debug exe is used only when there is no release exe, and none gives null", () => {
  const onlyDebug = targetWith("debug");
  expect(desktopExe(onlyDebug)).toBe(exe(onlyDebug, "debug"));
  expect(desktopExe(targetWith())).toBeNull();
});
