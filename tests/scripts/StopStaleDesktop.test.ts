import { describe, expect, test } from "bun:test";

import { HARNESS_NAME as NAME } from "@agent-harness/core/Identity";

import { staleOf } from "../../scripts/StopStaleDesktop";
import type { Running } from "../../scripts/StopStaleDesktop";

// What an earlier run of the desktop app leaves behind is stopped before the next start (the build cannot replace a running sidecar): only this checkout's own.

/** A Windows path from its parts (the project's name comes from its one home, never written here). */
const win = (...parts: string[]): string => parts.join("\\");
const ROOT = win("C:", "Work", NAME);
const TARGET = win(ROOT, "apps", `${NAME}-app`, "src-tauri", "target");
const API = `${NAME}-api.exe`;
const APP = `${NAME}-app.exe`;
const one = (id: number, name: string, path: string | null, command: string | null = null): Running => ({ id, name, path, command });
const vite = (root: string): string => `node "${win(root, "apps", `${NAME}-app`, "node_modules", "vite", "bin", "vite.js")}"`;

describe("which processes are stale", () => {
  test.each([
    ["the sidecar of the debug build", one(1, API, win(TARGET, "debug", API)), true],
    ["the app of the debug build", one(2, APP, win(TARGET, "debug", APP)), true],
    ["the sidecar of the release build", one(3, API, win(TARGET, "release", API)), true],
    ["the same path in another case or with slashes", one(4, API, `c:/work/${NAME.replace("a", "A")}/apps/${NAME}-app/src-tauri/target/debug/${API}`), true],
    ["the Vite server of the app", one(5, "node.exe", null, vite(ROOT)), true],
    ["an app of another checkout", one(6, APP, win("C:", "Other", NAME, "apps", `${NAME}-app`, "src-tauri", "target", "debug", APP)), false],
    ["a test build outside the checkout", one(7, APP, win("C:", "Temp", "ah-e2e", "tauri-target", "debug", APP)), false],
    ["a Vite server of another folder", one(8, "node.exe", null, 'node "C:\Other\app\node_modules\vite\bin\vite.js"'), false],
    ["another program of the checkout's target", one(9, "build_script_build.exe", win(TARGET, "debug", "build", "x", "build_script_build.exe")), false],
    ["a process with no path or command", one(10, "System", null), false],
  ])("%s: %p", (_what, process, expected) => {
    expect(staleOf([process], ROOT, 999)).toEqual(expected ? [process] : []);
  });

  test("the process that asks is never stopped", () => {
    const own = one(77, API, win(TARGET, "debug", API));
    expect(staleOf([own], ROOT, 77)).toEqual([]);
  });
});
