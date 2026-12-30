// G50 (tier app)
import { expect, test } from "bun:test";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnAppProcess, appExitConfirmed } from "../../../scripts/golden/AppProcess";

const ROOT = resolve(import.meta.dir, "../../..");
const enabled = process.env.GOLDEN_LOCAL_DACL_COMPILED === "1";

// Separate discovery name G50-CompiledLocalDacl; ordinary G50 remains unchanged.
test.skipIf(!enabled)("compiled embedded DACL asset: allow, refusals and Unicode stdin", async () => {
  if (process.platform !== "win32") throw new Error("GOLDEN_LOCAL_DACL_COMPILED requires Windows");
  const systemRoot = process.env.SystemRoot;
  if (!systemRoot) throw new Error("Windows SystemRoot is required");
  // Retain only this synthetic run's artifacts; no automatic deletion or purge.
  const dir = mkdtempSync(join(tmpdir(), `${HARNESS_NAME}-golden-dacl-\u00e9-`));
  const scratch = join(dir, "scratch");
  const cache = join(dir, "cache");
  mkdirSync(scratch);
  mkdirSync(cache);
  const env = {
    SystemRoot: systemRoot, SystemDrive: process.env.SystemDrive ?? "C:",
    PATH: [join(systemRoot, "System32"), join(systemRoot, "System32/WindowsPowerShell/v1.0")].join(";"),
    TEMP: scratch, TMP: scratch, BUN_INSTALL_CACHE_DIR: cache,
  };
  console.log(`compiled DACL artifacts: ${dir}`);

  async function run(phase: string, argv: string[], cwd: string, limitMs: number): Promise<string> {
    const jobDir = join(dir, phase);
    mkdirSync(jobDir);
    const started = Date.now();
    console.log(`compiled DACL ${phase}: start (0s)`);
    const owned = spawnAppProcess(argv, cwd, env, jobDir);
    let stdout = "", stderr = "";
    async function read(stream: ReadableStream<Uint8Array>, append: (value: string) => void): Promise<void> {
      const reader = stream.getReader();
      const decoder = new TextDecoder();
      let bytes = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > 1024 * 1024) throw new Error(`${phase} output byte limit`);
          append(decoder.decode(part.value, { stream: true }));
        }
        append(decoder.decode());
      } finally { reader.releaseLock(); }
    }
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const heartbeat = setInterval(() => console.log(`compiled DACL ${phase}: ${Math.round((Date.now() - started) / 1000)}s`), 15_000);
    const done = Promise.all([
      owned.termination,
      read(owned.child.stdout, value => { stdout += value; }),
      read(owned.child.stderr, value => { stderr += value; }),
    ]);
    const pause = (ms: number) => new Promise<undefined>(resolvePause => setTimeout(resolvePause, ms));
    try {
      const [exit] = await Promise.race([done, new Promise<never>((_, reject) => {
        timeout = setTimeout(() => reject(new Error(`STALE: compiled DACL ${phase}`)), limitMs);
      })]);
      if (!appExitConfirmed(exit) || exit.exitCode !== 0) throw new Error(`${phase} failed; see retained logs in ${jobDir}`);
      owned.release();
      return stdout;
    } catch (error) {
      owned.stop();
      let exit = await Promise.race([owned.termination, pause(3000)]);
      if (!exit || !appExitConfirmed(exit)) {
        owned.forceStop();
        exit = await Promise.race([owned.termination, pause(3000)]);
      }
      if (!exit || !appExitConfirmed(exit)) throw new Error(`${phase} owned job exit unconfirmed`, { cause: error });
      owned.release();
      throw error;
    } finally {
      clearTimeout(timeout);
      clearInterval(heartbeat);
      writeFileSync(join(jobDir, "stdout.log"), stdout);
      writeFileSync(join(jobDir, "stderr.log"), stderr);
      console.log(`compiled DACL ${phase}: finished (${Math.round((Date.now() - started) / 1000)}s)`);
    }
  }

  const binary = join(dir, "compiled-local-dacl.exe");
  await run("build", [process.execPath, "--no-env-file", "--no-install", join(ROOT, "scripts/BuildSidecar.ts"),
    join(ROOT, "tests/golden/fixtures/CompiledLocalDacl.ts"), binary, "--build-id", "f".repeat(40)], ROOT, 120_000);
  const result = await run("probe", [binary], scratch, 30_000);
  expect(result.trim()).toBe("compiled_local_dacl_verified cases=3 unicode=1");
}, 170_000);
