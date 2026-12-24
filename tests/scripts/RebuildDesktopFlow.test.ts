import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  mkdirSync(join(main, "scripts"), { recursive: true });
  mkdirSync(data, { recursive: true });
  for (const name of ["model_labs.yaml", "model_providers.yaml", "system_prompt.md", "plugins.desktop.yaml"]) writeFileSync(join(main, "config", name), "x");
  const marks = join(base, "marks").replaceAll("\\", "/");
  mkdirSync(marks);
  const stub = (file: string): string => `bun -e "require('fs').writeFileSync('${marks}/${file}', process.env.AGENT_HARNESS_MODEL_PROFILE ?? 'default')"`;
  writeFileSync(
    join(main, "package.json"),
    JSON.stringify({ name: "stub", private: true, dependencies: { left: "file:./left" }, scripts: { "app:desktop:local:build": build.replace("{built}", stub("built")), "app:desktop:local:run": stub("ran") } }),
  );
  writeFileSync(join(main, "scripts", "StopStaleDesktop.ts"), `require("fs").writeFileSync("${marks}/stopped", "x");\n`);
  sh(main, "git", "init", "-q");
  // an empty project gets no lockfile, so the stub has one local dependency
  mkdirSync(join(main, "left"));
  writeFileSync(join(main, "left", "package.json"), JSON.stringify({ name: "left", version: "1.0.0" }));
  writeFileSync(join(main, ".gitignore"), "node_modules\n");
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
  const log = data !== undefined && existsSync(join(data, "runner.log")) ? readFileSync(join(data, "runner.log"), "utf8").slice(-2000) : "";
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
    const proc = run(main, data);
    await until(() => statusOf(data).state === "ready_to_swap", "the build finishes", 90_000, data);
    expect(statusOf(data)).toMatchObject({ state: "ready_to_swap", ref: "dev", profile: "" });
    expect(existsSync(join(marks, "built"))).toBe(true);
    expect(existsSync(join(marks, "stopped"))).toBe(false);
    expect(existsSync(join(marks, "ran"))).toBe(false);
    writeFileSync(join(data, "rebuild", "go"), "");
    await until(() => statusOf(data).state === "done", "the swap ends");
    expect(existsSync(join(marks, "stopped"))).toBe(true);
    expect(readFileSync(join(marks, "ran"), "utf8")).toBe("default");
    expect(await proc.exited).toBe(0);
    expect(existsSync(join(data, "rebuild", "lock"))).toBe(false);
  });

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
