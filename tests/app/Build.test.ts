import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";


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
