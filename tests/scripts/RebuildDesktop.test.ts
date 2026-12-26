import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { buildEnv, hookOf, launchEnv, plainWindowsPath, slotsOf } from "@agent-harness/app/features/rebuild/Plan";
import { expandWindowsVars, windowsRunnerEnv } from "@agent-harness/app-scripts/RebuildDesktop";

describe("plainWindowsPath", () => {
  test.each([
    ["a verbatim drive path", "\\\\?\\C:\\Users\\me\\AppData\\Roaming\\com.agentharness.desktop", "C:\\Users\\me\\AppData\\Roaming\\com.agentharness.desktop"],
    ["a verbatim UNC path", "\\\\?\\UNC\\server\\share\\folder", "\\\\server\\share\\folder"],
    ["an ordinary Win32 path", "C:\\orca\\repo", "C:\\orca\\repo"],
  ])("%s", (_name, input, expected) => {
    expect(plainWindowsPath(input)).toBe(expected);
  });
});

describe("the slots", () => {
  test("two worktrees next to the main checkout, stripping any verbatim prefix", () => {
    const main = join("C:\\", "orca", "repo");
    expect(slotsOf(main)).toEqual([join("C:\\", "orca", "repo-worktrees", "app-run"), join("C:\\", "orca", "repo-worktrees", "app-run-b")]);
    expect(slotsOf(`\\\\?\\${main}`)).toEqual([join("C:\\", "orca", "repo-worktrees", "app-run"), join("C:\\", "orca", "repo-worktrees", "app-run-b")]);
  });
});

describe("the environment of the build", () => {
  const base = { DEEPSEEK_API_KEY: "fixture", openrouter_api_key: "fixture", PATH: "p", HOME: "h", AGENT_HARNESS_DATA_DIR: "x", AGENT_HARNESS_MODEL_PROFILE: "old", TAURI_DEV: "1", tauri_x: "1" };
  test("drops the settings of the running app and the old profile", () => {
    expect(buildEnv(base, "")).toEqual({ PATH: "p", HOME: "h" });
  });
  test("restores only provider variables at launch without changing the build", () => {
    const build = buildEnv(base, "");
    expect(launchEnv(build, { ...base, OPENROUTER_API_KEY: "second" })).toEqual({ PATH: "p", HOME: "h", DEEPSEEK_API_KEY: "fixture", OPENROUTER_API_KEY: "second" });
    expect(build).not.toHaveProperty("DEEPSEEK_API_KEY");
  });
  test("sets the chosen profile", () => {
    expect(buildEnv(base, "gw")).toEqual({ PATH: "p", HOME: "h", AGENT_HARNESS_MODEL_PROFILE: "gw" });
  });

  test("reconstructs standard Windows variables and PATH when started from the scrubbed managed launcher", () => {
    const scrubbed = {
      AGENT_HARNESS_DATA_DIR: "\\\\?\\C:\\Users\\me\\AppData\\Roaming\\com.agentharness.desktop",
      APPDATA: "C:\\Users\\me\\AppData\\Roaming",
      LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local",
      SystemRoot: "C:\\Windows",
      TEMP: "C:\\Users\\me\\AppData\\Local\\Temp",
      TMP: "C:\\Users\\me\\AppData\\Local\\Temp",
    };
    const env = windowsRunnerEnv(scrubbed, "os-llm-gateway-apex", {
      bunPath: "\\\\?\\C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\bun\\bin\\bun.exe",
      home: "C:\\Users\\me",
      registryPaths: () => ["%SystemRoot%\\system32;C:\\Program Files\\Git\\cmd", "%USERPROFILE%\\AppData\\Roaming\\npm"],
    });
    expect(env.AGENT_HARNESS_DATA_DIR).toBeUndefined();
    expect(env.AGENT_HARNESS_MODEL_PROFILE).toBe("os-llm-gateway-apex");
    expect(env.SystemDrive).toBe("C:");
    expect(env.USERPROFILE).toBe("C:\\Users\\me");
    expect(env.ProgramData).toBe("C:\\ProgramData");
    expect(env.ComSpec).toBe(join("C:\\Windows", "System32", "cmd.exe"));
    expect(env.PATH?.split(";").slice(0, 4)).toEqual([
      "C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\bun\\bin",
      "C:\\Windows\\system32",
      "C:\\Program Files\\Git\\cmd",
      "C:\\Users\\me\\AppData\\Roaming\\npm",
    ]);
  });

  test("expandWindowsVars resolves placeholders case-insensitively and leaves unknown ones intact", () => {
    expect(expandWindowsVars("%userprofile%\\bin;%UNKNOWN%", { USERPROFILE: "C:\\Users\\me" })).toBe("C:\\Users\\me\\bin;%UNKNOWN%");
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
