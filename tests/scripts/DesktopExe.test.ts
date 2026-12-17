import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { BUILD_HINT, MANAGED_BUILD_HINT, desktopExe, managedDesktopExe } from "../e2e/support/Desktop";
import { gateOf } from "../../scripts/RunWebview2";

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

test.each([
  ["debug exe present", ["debug", "release"], "debug"],
  ["only a release exe", ["release"], null],
  ["nothing built", [], null],
] as const)("managedDesktopExe: %s", (_name, kinds, want) => {
  const target = targetWith(...kinds);
  expect(managedDesktopExe(target)).toBe(want === null ? null : exe(target, want));
});

// The runner gate per spec: a UI Automation spec needs the managed build, every other spec the CDP exe.
test.each([
  ["PluginData.webview2.ts", { cdp: "a", managed: null }, MANAGED_BUILD_HINT],
  ["PluginData.webview2.ts", { cdp: null, managed: "b" }, null],
  ["Dock.webview2.ts", { cdp: null, managed: "b" }, BUILD_HINT],
] as const)("gateOf: %s with %j", (file, exes, want) => {
  expect(gateOf(file, "win32", exes)).toBe(want);
});
