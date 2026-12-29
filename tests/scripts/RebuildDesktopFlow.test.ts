import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DESKTOP_SHORTCUT } from "@agent-harness/app-scripts/DesktopShortcut";
import { slotsOf } from "@agent-harness/app/features/rebuild/Plan";
import { parseStatus } from "@agent-harness/app/features/rebuild/State";

// The real runner against a throwaway git checkout whose build and run steps are stubs.
const RUNNER = join(import.meta.dir, "..", "..", "apps", "agent-harness-app", "scripts", "RebuildDesktop.ts");
const windows = process.platform === "win32";
const roots: string[] = [];

const sh = (cwd: string, ...cmd: string[]): void => {
  const out = Bun.spawnSync(cmd, { cwd, windowsHide: true });
  if (out.exitCode !== 0) throw new Error(`${cmd.join(" ")}: ${out.stderr.toString()}`);
};

/** A checkout with a `dev` branch, the config files the runner copies, and stub scripts: `build` is the body of the build step. */
function checkout(build: string) {
  const base = mkdtempSync(join(tmpdir(), "rebuild-flow-"));
  roots.push(base);
  const main = join(base, "repo");
  const data = join(base, "data");
  mkdirSync(join(main, "config"), { recursive: true });
  mkdirSync(join(main, "apps", "agent-harness-api", "resources"), { recursive: true });
  mkdirSync(join(main, "scripts"), { recursive: true });
  mkdirSync(join(main, "apps", "agent-harness-app", "src-tauri"), { recursive: true });
  mkdirSync(data, { recursive: true });
  for (const name of ["model_labs.yaml", "model_providers.yaml", "system_prompt.md"]) writeFileSync(join(main, "config", name), "x");
  writeFileSync(join(main, "apps", "agent-harness-api", "resources", "plugins.desktop.yaml"), "x");
  writeFileSync(
    join(main, "apps", "agent-harness-app", "src-tauri", ".gitignore"),
    "/resources/plugins.yaml\n/resources/profile_plugins.yaml\n/resources/model_labs.yaml\n/resources/model_providers.yaml\n/resources/system_prompt.md\n",
  );
  const marks = join(base, "marks").replaceAll("\\", "/");
  mkdirSync(marks);
  const stub = (file: string): string => {
    const recordData = file === "ran" ? `require('fs').writeFileSync('${marks}/data', process.env.AGENT_HARNESS_DATA_DIR);` : "";
    return `bun -e "${recordData}require('fs').writeFileSync('${marks}/${file}', process.env.AGENT_HARNESS_MODEL_PROFILE ?? 'default')"`;
  };
  writeFileSync(
    join(main, "package.json"),
    JSON.stringify({ name: "stub", private: true, dependencies: { left: "file:./left" }, scripts: { "agha:build:windows:local": build.replace("{built}", stub("built")), "agha:launch:windows:local": stub("ran") } }),
  );
  writeFileSync(join(main, "scripts", "StopStaleDesktop.ts"), `require("fs").writeFileSync("${marks}/stopped", "x");\n`);
  sh(main, "git", "init", "-q");
  // an empty project gets no lockfile, so the stub has one local dependency
  mkdirSync(join(main, "left"));
  writeFileSync(join(main, "left", "package.json"), JSON.stringify({ name: "left", version: "1.0.0" }));
  writeFileSync(join(main, ".gitignore"), "node_modules\n/local/\n");
  sh(main, process.execPath, "install");
  sh(main, "git", "add", "-A");
  sh(main, "git", "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-qm", "stub");
  sh(main, "git", "branch", "-M", "dev");
  return { main, data, marks };
}

const statusOf = (data: string) => parseStatus(existsSync(join(data, "rebuild", "status.json")) ? readFileSync(join(data, "rebuild", "status.json"), "utf8") : null);

async function until(check: () => boolean, what: string, ms = 90_000, data?: string): Promise<void> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (check()) return;
    await Bun.sleep(100);
  }
  const logPath = data === undefined ? null : [join(data, "runner.log"), join(data, "rebuild", "rebuild.log")].find((path) => existsSync(path)) ?? null;
  const log = logPath !== null ? readFileSync(logPath, "utf8").slice(-2000) : "";
  throw new Error(`STALE: ${what}\n${log}`);
}

function run(main: string, data: string, profile = "") {
  return Bun.spawn([process.execPath, RUNNER, "--data", data, "--root", main, "--profile", profile], { stdout: Bun.file(join(data, "runner.log")), stderr: Bun.file(join(data, "runner.log")), windowsHide: true });
}

afterAll(() => {
  for (const base of roots.splice(0)) {
    try {
      rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
});

describe.skipIf(!windows)("the rebuild runner", () => {
  test("builds in a slot, waits for the go, stops the old app, runs the new build and says done", async () => {
    const { main, data, marks } = checkout("{built}");
    const shortcut = join(main, DESKTOP_SHORTCUT);
    writeFileSync(shortcut, "previous");
    const proc = run(main, data);
    await until(() => statusOf(data).state === "ready_to_swap", "the build finishes", 90_000, data);
    expect(statusOf(data)).toMatchObject({ state: "ready_to_swap", ref: "dev", profile: "" });
    expect(existsSync(join(marks, "built"))).toBe(true);
    expect(existsSync(join(marks, "stopped"))).toBe(false);
    expect(existsSync(join(marks, "ran"))).toBe(false);
    expect(readFileSync(shortcut, "utf8")).toBe("previous");
    writeFileSync(join(data, "rebuild", "go"), "");
    await until(() => statusOf(data).state === "done", "the swap ends");
    expect(existsSync(join(marks, "stopped"))).toBe(true);
    expect(readFileSync(join(marks, "ran"), "utf8")).toBe("default");
    expect(readFileSync(join(marks, "data"), "utf8")).toBe(data);
    expect(await proc.exited).toBe(0);
    const link = Bun.spawnSync(["powershell.exe", "-NoProfile", "-NonInteractive", "-Command",
      "(New-Object -ComObject WScript.Shell).CreateShortcut($env:LINK_FILE).WorkingDirectory"], {
      env: { ...process.env, LINK_FILE: shortcut }, windowsHide: true, timeout: 10000,
    });
    expect(link.stdout.toString().trim()).toBe(slotsOf(main)[0]);
    expect(existsSync(join(data, "rebuild", "lock"))).toBe(false);
  });

  test("detaches with --spawn under a scrubbed managed-outer environment, a verbatim \\\\?\\ data path, a bun hook and profile plugins, and reuses the slot cleanly", async () => {
    const { main, marks } = checkout("{built}");
    const bracketData = join(main, "..", "data [managed] '1'");
    mkdirSync(bracketData, { recursive: true });
    mkdirSync(join(main, "local", "profiles", "gw"), { recursive: true });
    writeFileSync(join(main, "local", "profiles", "gw", "plugins.yaml"), "plugins: []\n");
    writeFileSync(
      join(main, "local", "rebuild.json"),
      JSON.stringify({ before: { gw: ["bun", "-e", `require("fs").writeFileSync(${JSON.stringify(join(marks, "hooked"))}, process.env.SystemDrive ?? "")`] } }),
    );
    const scrubbedEnv: Record<string, string> = {
      AGENT_HARNESS_DATA_DIR: `\\\\?\\${bracketData}`,
      APPDATA: process.env.APPDATA ?? join(tmpdir(), "roaming"),
      LOCALAPPDATA: process.env.LOCALAPPDATA ?? join(tmpdir(), "local"),
      SystemRoot: process.env.SystemRoot ?? "C:\\Windows",
      TEMP: tmpdir(),
      TMP: tmpdir(),
    };
    for (let pass = 1; pass <= 2; pass++) {
      rmSync(join(marks, "hooked"), { force: true });
      rmSync(join(marks, "ran"), { force: true });
      const tramp = Bun.spawnSync(
        [process.execPath, "--no-install", "--no-env-file", RUNNER, "--spawn", "--data", `\\\\?\\${bracketData}`, "--root", `\\\\?\\${main}`, "--profile", "gw"],
        { cwd: main, env: scrubbedEnv, windowsHide: true },
      );
      expect(tramp.exitCode).toBe(0);
      await until(() => statusOf(bracketData).state === "ready_to_swap", `pass ${pass} build finishes`, 90_000, bracketData);
      expect(readFileSync(join(marks, "hooked"), "utf8")).toMatch(/^[A-Za-z]:$/);
      writeFileSync(join(bracketData, "rebuild", "go"), "");
      await until(() => statusOf(bracketData).state === "done", `pass ${pass} swap ends`, 30_000, bracketData);
      expect(readFileSync(join(marks, "ran"), "utf8")).toBe("gw");
      expect(existsSync(join(main, DESKTOP_SHORTCUT))).toBe(true);
    }
    expect(readFileSync(join(bracketData, "rebuild", "rebuild.log"), "utf8")).toContain("done:");
  }, 60_000);

  test("a failed build is failed at the build step and the app is never stopped", async () => {
    const { main, data, marks } = checkout('bun -e "process.exit(3)"');
    expect(await run(main, data).exited).toBe(1);
    expect(statusOf(data)).toMatchObject({ state: "failed", step: "build" });
    expect(existsSync(join(marks, "stopped"))).toBe(false);
  });

  test("a cancel during the build ends it as canceled and the app is never stopped", async () => {
    const { main, data, marks } = checkout('bun -e "await Bun.sleep(60000)"');
    const proc = run(main, data);
    await until(() => {
      const status = statusOf(data);
      return status.state === "building" && status.phase === "build";
    }, "the build starts", 30_000, data);
    writeFileSync(join(data, "rebuild", "cancel"), "");
    await until(() => statusOf(data).state === "canceled", "the cancel lands", 30_000);
    expect(await proc.exited).toBe(0);
    expect(existsSync(join(marks, "stopped"))).toBe(false);
  });

  test("an unknown profile fails at prepare", async () => {
    const { main, data } = checkout("{built}");
    expect(await run(main, data, "nope").exited).toBe(1);
    expect(statusOf(data)).toMatchObject({ state: "failed", step: "prepare" });
  });

  test("a second runner is refused while one is live", async () => {
    const { main, data } = checkout('bun -e "await Bun.sleep(60000)"');
    const first = run(main, data);
    await until(() => statusOf(data).state === "building", "the first starts");
    expect(await run(main, data).exited).toBe(3);
    writeFileSync(join(data, "rebuild", "cancel"), "");
    await first.exited;
  });
});
