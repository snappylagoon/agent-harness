import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// One compiled hello, end to end (docs/COMPILED_BUILD.md). It compiles a 120 MB executable, so it runs only when asked:
// COMPILED_BUILD=1 bun test tests/host/CompiledBuild.test.ts. The first run of a new executable can wait on antivirus: a step that
// passes its limit prints STALE and is stopped.
const enabled = process.env["COMPILED_BUILD"] === "1";
const root = join(import.meta.dir, "../..");

async function step(name: string, cmd: string[], timeoutMs: number): Promise<{ code: number; out: string }> {
  const started = performance.now();
  const proc = Bun.spawn(cmd, { cwd: tmpdir(), stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => {
    console.log(`STALE: ${name}`);
    proc.kill();
  }, timeoutMs);
  const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
  const code = await proc.exited;
  clearTimeout(timer);
  console.log(`${name}: exit ${code} in ${Math.round((performance.now() - started) / 1000)} s`);
  return { code, out: out + err };
}

describe.skipIf(!enabled)("compiled build", () => {
  test("the build script makes an executable that runs a turn and an extraction in its own worker", async () => {
    const dir = mkdtempSync(join(tmpdir(), "compiled-build-"));
    const exe = join(dir, process.platform === "win32" ? "hello.exe" : "hello");
    try {
      const build = await step(
        "build",
        [process.execPath, join(root, "scripts/BuildSidecar.ts"), join(root, "tests/host/compiled/Hello.ts"), exe, "--minify", "--worker", join(root, "packages/plugin-extractors/src/Worker.ts")],
        55_000,
      );
      expect(build.code).toBe(0);
      const run = await step("run", [exe], 55_000);
      expect(JSON.parse(run.out.trim().split("\n").pop()!)).toEqual({ state: "final_answer", unit: "from the worker" });
    } finally {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // the executable may still be held
      }
    }
  }, 120_000);
});
