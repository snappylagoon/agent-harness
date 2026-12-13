import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// The web UI builds with Vite. Opt in with APP_BUILD=1 (it takes 5 to 20 s and writes a folder): the build is what Tauri loads, so a
// source that type-checks but does not bundle (a Node-only import in the browser code) fails here. `bun run build` in the app does the same.

// the app folder, found through the package name (a test does not spell the project's name: tests/bdd/GuardSteps.ts)
const APP = dirname(dirname(Bun.resolveSync("@agent-harness/app/App", import.meta.dir)));

describe.skipIf(process.env["APP_BUILD"] !== "1")("vite build", () => {
  test("completes and writes index.html with its scripts", () => {
    const outDir = mkdtempSync(join(tmpdir(), "app-build-"));
    try {
      const build = Bun.spawnSync(["bun", "run", "build", "--", "--outDir", outDir], { cwd: APP, stdout: "pipe", stderr: "pipe", timeout: 120_000 });
      const log = `${build.stdout.toString()}${build.stderr.toString()}`;
      expect(build.exitCode, log.split("\n").slice(-20).join("\n")).toBe(0);
      expect(existsSync(join(outDir, "index.html"))).toBe(true);
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 150_000);
});
