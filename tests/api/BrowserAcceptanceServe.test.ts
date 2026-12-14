import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { withTimeout } from "@agent-harness/core";
const prefix = join(tmpdir(), "browser-acceptance-serve-"), directories: string[] = [];
afterEach(() => { for (const directory of directories.splice(0)) { if (!directory.startsWith(prefix)) throw Error("task cleanup containment refused"); rmSync(directory, { recursive: true, force: true }); } });

test.each(["cleanup_probe", "model"] as const)("%s derived Serve settings admit only the fixed app origin and keep configuration under task data", async mode => {
  const data = mkdtempSync(prefix); directories.push(data);
  // An owned process lets Windows release directory-watch handles before deleting the private test root.
  const child = Bun.spawn([process.execPath, "--no-install", "--no-env-file", resolve("tests/fixtures/browser-acceptance/ServeProbe.ts"), data, mode], { cwd: data, env: { SystemRoot: process.env["SystemRoot"] ?? "C:/WINDOWS" }, stdout: "pipe", stderr: "pipe" });
  const stdout = new Response(child.stdout).text(), stderr = new Response(child.stderr).text();
  try {
    expect(await withTimeout(15, () => child.exited)).toBe(0);
    expect(JSON.parse((await stdout).trim())).toEqual({ mode, cors: true, private_roots: true, native_or_model_execution: false });
    expect(await stderr).toBe("");
  } finally { if (child.exitCode === null) { child.kill(); await child.exited; } }
});
