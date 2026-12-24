import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { buildEnv, hookOf, slotsOf } from "@agent-harness/app/features/rebuild/Plan";

describe("the slots", () => {
  test("two worktrees next to the main checkout", () => {
    const main = join("C:\\", "orca", "repo");
    expect(slotsOf(main)).toEqual([join("C:\\", "orca", "repo-worktrees", "app-run"), join("C:\\", "orca", "repo-worktrees", "app-run-b")]);
  });
});

describe("the environment of the build", () => {
  const base = { PATH: "p", HOME: "h", AGENT_HARNESS_DATA_DIR: "x", AGENT_HARNESS_MODEL_PROFILE: "old", TAURI_DEV: "1", tauri_x: "1" };
  test("drops the settings of the running app and the old profile", () => {
    expect(buildEnv(base, "")).toEqual({ PATH: "p", HOME: "h" });
  });
  test("sets the chosen profile", () => {
    expect(buildEnv(base, "gw")).toEqual({ PATH: "p", HOME: "h", AGENT_HARNESS_MODEL_PROFILE: "gw" });
  });
});

describe("the per-machine hook", () => {
  const file = JSON.stringify({ before: { gw: ["bun", "run", "local", "combine"], bad: "x", empty: [], mixed: ["a", 1] } });
  test.each([
    ["a profile with a command", file, "gw", ["bun", "run", "local", "combine"]],
    ["a profile with no row", file, "other", null],
    ["a row that is not a list", file, "bad", null],
    ["an empty list", file, "empty", null],
    ["a list with a non-string", file, "mixed", null],
    ["no file", null, "gw", null],
    ["a broken file", "{", "gw", null],
  ])("%s", (_name, text, profile, expected) => {
    expect(hookOf(text, profile)).toEqual(expected);
  });
});
