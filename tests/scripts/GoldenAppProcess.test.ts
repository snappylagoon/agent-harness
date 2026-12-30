import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, spyOn, test } from "bun:test";

import { appExitConfirmed, spawnAppProcess } from "../../scripts/golden/AppProcess";
import type { AppProcessExit } from "../../scripts/golden/AppProcess";
import { goldenBunCommand } from "../../scripts/golden/BunCommand";

const root = resolve(import.meta.dir, "../..");
const pause = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
async function until(check: () => boolean, label: string): Promise<void> {
  const end = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() >= end) throw new Error(`fixture timeout: ${label}`);
    await pause(50);
  }
}

async function withSentinel(
  work: (sentinel: ReturnType<typeof Bun.spawn>, alive: () => boolean) => Promise<void>,
  onStopped: (exit: AppProcessExit) => void = () => undefined,
): Promise<void> {
  let status: AppProcessExit | undefined;
  let record: (exit: AppProcessExit) => void = () => undefined;
  const terminated = new Promise<AppProcessExit>((done) => { record = done; });
  const sentinel = Bun.spawn([process.execPath, "--no-env-file", "--no-install", "-e", "setInterval(()=>{},1000)"], {
    stdout: "ignore", stderr: "ignore", stdin: "ignore", timeout: 45_000, killSignal: "SIGKILL",
    onExit: (_child, exitCode, signalCode, error) => {
      status = { exitCode: exitCode ?? null, signalCode: signalCode ?? null, ...(error ? { error: String(error) } : {}) }; record(status);
    },
  });
  try { await work(sentinel, () => status === undefined); }
  finally {
    if (status === undefined) sentinel.kill("SIGKILL");
    await sentinel.exited;
    const exit = await terminated;
    if (!appExitConfirmed(exit)) throw new Error(`sentinel exit unconfirmed: ${JSON.stringify(exit)}`);
    onStopped(exit);
  }
}

// A real Bun test invocation proves the RSS --preload does not replace bunfig.toml's guards.
test("RSS preload keeps both strict lease guards active in a fresh Bun test child", async () => {
  const argv = goldenBunCommand([process.execPath, "test", "--timeout=10000", "--preload", join(root, "scripts/golden/AppShardPreload.ts"), "./tests/scripts/fixtures/GoldenStrict.fixture.test.ts"], false);
  const child = Bun.spawn(argv, { cwd: root, env: { ...process.env, LIVE: "0", GOLDEN_APP_SHARD: "1", GOLDEN_STRICT_PROBE: "1", NO_COLOR: "1", FORCE_COLOR: "0" }, stdout: "pipe", stderr: "pipe", timeout: 20_000, killSignal: "SIGKILL" });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  const text = out + err;
  expect(code, text).toBe(0);
  expect(text).toContain("GOLDEN_APP_RSS ");
  expect(text).toContain("(pass) strict guards with RSS preload > nested lease strict guard is active");
  expect(text).toContain("(pass) strict guards with RSS preload > external lease strict guard is active");
  expect(text).toMatch(/2 pass/);
}, 30_000);

for (const force of [false, true]) {
  test.skipIf(process.platform !== "win32")(`Windows owned job stops descendant after Bun parent exit (${force ? "supervisor handle" : "cancel request"})`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "golden app owned job "));
    const beat = join(dir, "descendant-heartbeat");
    const parentExited = join(dir, "parent-exited");
    const fixture = join(dir, "parent.ts");
    const descendant = `const fs=require('node:fs');const p=${JSON.stringify(beat)};const beat=()=>fs.writeFileSync(p,String(Date.now()));beat();setInterval(beat,50);`;
    writeFileSync(fixture, `
      import { existsSync } from 'node:fs';
      let exit;
      const child=Bun.spawn([process.execPath,'--no-env-file','--no-install','-e',${JSON.stringify(descendant)}],{
        detached:true,stdout:'inherit',stderr:'inherit',stdin:'ignore',
        onExit:(_child,code,signal,error)=>{exit={code,signal,error:error?String(error):undefined};}
      });
      child.unref();
      const deadline=Date.now()+10000;
      while(!existsSync(${JSON.stringify(beat)})) {
        if(exit)throw new Error('descendant exited before readiness: '+JSON.stringify(exit));
        if(Date.now()>deadline)throw new Error('descendant readiness timeout');
        await Bun.sleep(20);
      }
      await Bun.write(${JSON.stringify(parentExited)},'exiting');process.exit(0);
    `);
    await withSentinel(async (_unrelated, sentinelAlive) => {
      const owned = spawnAppProcess([process.execPath, "--no-env-file", "--no-install", fixture], root, { ...process.env }, dir);
      let completed = false;
      let proofPassed = false;
      let diagnostics = "not exited";
      const phase = (): string => { try { return readFileSync(owned.statusPath, "utf8"); } catch { return "status unavailable"; } };
      const drained = Promise.all([new Response(owned.child.stdout).text(), new Response(owned.child.stderr).text(), owned.termination]).then((result) => {
        completed = true;
        diagnostics = JSON.stringify({ exit: result[2], stdout: result[0].slice(-4000), stderr: result[1].slice(-4000), phase: phase() });
        return result;
      });
      try {
        await until(() => {
          if (completed) throw new Error(`owned job exited before fixture readiness: ${diagnostics}; evidence=${dir}`);
          return existsSync(beat) && existsSync(parentExited) && phase().includes("root-exited:0;job-active:");
        }, "descendant ready after parent exit");
        await pause(200);
        expect(completed).toBe(false); // Supervisor and pipes outlive the exited Bun root.
        if (force) owned.forceStop(); else owned.stop();
        await until(() => completed, "job empty and pipes drained");
        const [, stderr] = await drained;
        expect(stderr).not.toContain("assign app child to job");
        const stoppedBeat = readFileSync(beat, "utf8");
        await pause(200);
        expect(readFileSync(beat, "utf8")).toBe(stoppedBeat);
        expect(sentinelAlive()).toBe(true);
        owned.release();
        proofPassed = true;
      } finally {
        owned.forceStop();
        await until(() => completed, "final owned job cleanup");
        await drained;
        if (proofPassed) rmSync(dir, { recursive: true, force: true });
        else console.error(`owned job fixture evidence retained: ${dir}; ${diagnostics}`);
      }
    });
  }, 50_000);
}

test("fixture sentinel is stopped even when supervisor spawn throws synchronously", async () => {
  let exit: AppProcessExit | undefined;
  await expect(withSentinel(async () => {
    const spawnSupervisor = (): never => { throw new Error("synchronous supervisor spawn failure"); };
    spawnSupervisor();
  }, (stopped) => { exit = stopped; })).rejects.toThrow("synchronous supervisor spawn failure");
  expect(exit).toBeDefined();
  expect(appExitConfirmed(exit!)).toBe(true);
  expect(exit!.exitCode !== null || exit!.signalCode !== null).toBe(true);
}, 10_000);

test.each([
  [{ exitCode: 0, signalCode: null }, true],
  [{ exitCode: null, signalCode: "SIGKILL" }, true],
  [{ exitCode: null, signalCode: null }, false],
  [{ exitCode: null, signalCode: 0 }, false],
  [{ exitCode: Number.NaN, signalCode: null }, false],
  [{ exitCode: 1, signalCode: null, error: "waitpid failed" }, false],
] as const)("process exit confirmation %j", (exit, expected) => {
  expect(appExitConfirmed(exit)).toBe(expected);
});

test("synchronous supervisor spawn errors include the failing stage", () => {
  const dir = mkdtempSync(join(tmpdir(), "golden spawn failure "));
  const spawn = spyOn(Bun, "spawn").mockImplementation(() => { throw new Error("ENOENT fixture supervisor"); });
  try {
    expect(() => spawnAppProcess([process.execPath, "--no-install", "unused.ts"], root, {}, dir)).toThrow("app supervisor spawn failed");
  } finally { spawn.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
});

test("onExit retains asynchronous spawn/wait errors rather than treating them as termination proof", async () => {
  const dir = mkdtempSync(join(tmpdir(), "golden exit error "));
  const fake = { exited: Promise.resolve(1), exitCode: null, signalCode: null };
  const spawn = spyOn(Bun, "spawn").mockReturnValue(fake as never);
  try {
    const owned = spawnAppProcess([process.execPath, "--no-install", "unused.ts"], root, {}, dir);
    const options = spawn.mock.calls[0]?.[1] as unknown as { onExit: (child: unknown, code: number | null, signal: null, error: Error) => void };
    options.onExit(fake, null, null, new Error("fixture waitpid failure"));
    const exit = await owned.termination;
    expect(exit.error).toContain("fixture waitpid failure");
    expect(appExitConfirmed(exit)).toBe(false);
  } finally { spawn.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
});
