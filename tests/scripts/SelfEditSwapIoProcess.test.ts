import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import { SelfEditSwapIoProcess } from "../../scripts/selfedit/SwapIoProcess";
import { NativePromotionFence } from "../../scripts/selfedit/Lock";
import { closeSwapIoBuild, swapIoCustody } from "./fixtures/SwapIoCustody";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of cleanup.splice(0)) await close(); });
afterAll(closeSwapIoBuild);
describe.skipIf(process.platform !== "win32")("S6 native I/O process custody", () => {
  test("strict metadata receives stdout separately from bounded private stderr", async () => {
    const custody = await swapIoCustody(); cleanup.push(custody.close);
    const io = new SelfEditSwapIoProcess(custody.fence, "session", custody.root, custody.environment);
    const result = await io.run(process.execPath, ["--no-env-file", "-e", 'console.log("metadata");console.error("synthetic-private-diagnostic")'], AbortSignal.timeout(10000), 5000);
    expect(result).toEqual({ exitCode: 0, stdout: "metadata\n" });
  }, 20000);
  test("real controller death reconciles stopped descendants under a higher kernel fence without replaying old I/O", async () => {
    const compiled = await swapIoCustody(); const binary = compiled.binary, environment = compiled.environment; await compiled.close();
    const common = mkdtempSync(join(tmpdir(), "swap-io-controller-")), deployment = join(common, "deployment"), command = join(common, "tree.js"), input = join(common, "input.json");
    writeFileSync(command, 'import{spawn}from"node:child_process";import{writeFileSync}from"node:fs";const c=spawn(process.execPath,["--no-env-file","-e","setInterval(()=>{},1000)"],{stdio:"ignore",detached:true});writeFileSync("grandchild.pid",String(c.pid));c.unref();setInterval(()=>{},1000);');
    writeFileSync(input, JSON.stringify({ binary, common, deployment, command }));
    const driver = Bun.spawn([process.execPath, "--no-env-file", resolve("tests/scripts/fixtures/SwapIoController.ts"), input], { env: environment, stdout: "ignore", stderr: "ignore", timeout: 25000 });
    let fence: NativePromotionFence | undefined;
    try {
      const deadline = Date.now() + 15000, pidPath = join(deployment, "grandchild.pid");
      while (!existsSync(pidPath) && driver.exitCode === null && Date.now() < deadline) await Bun.sleep(25);
      if (!existsSync(pidPath)) throw new Error("STALE: disposable I/O controller startup");
      const pid = Number(readFileSync(pidPath, "utf8")), previous = JSON.parse(readFileSync(join(common, "lease.json"), "utf8"));
      driver.kill(); await driver.exited;
      console.info("I/O recovery: original controller exit confirmed");
      const end = Date.now() + 10000;
      while (!fence) {
        try { fence = await NativePromotionFence.acquire(binary, common, deployment, { jobId: "job", attempt: 1, deploymentId: "fixture" }); }
        catch { if (Date.now() >= end) throw new Error("STALE: I/O kernel fence recovery"); await Bun.sleep(50); }
      }
      expect(fence.receipt.generation).toBeGreaterThan(previous.generation);
      const io = new SelfEditSwapIoProcess(fence, "session", deployment, environment);
      await io.assertStopped();
      console.info("I/O recovery: native stopped observation confirmed");
      let alive = true; try { process.kill(pid, 0); } catch { alive = false; }
      expect(alive).toBe(false);
      expect((await io.run(process.execPath, ["--no-env-file", "-e", 'console.log("recovered")'], AbortSignal.timeout(10000), 5000)).exitCode).toBe(0);
      expect(Number(readFileSync(pidPath, "utf8"))).toBe(pid);
    } finally {
      if (driver.exitCode === null) { driver.kill(); await driver.exited; }
      await fence?.release();
      rmSync(common, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }, 45000);
  test.each(["timeout", "cancel"])("%s confirms the actual descendant tree stopped before another I/O operation", async cause => {
    const custody = await swapIoCustody(); cleanup.push(custody.close);
    console.info(`I/O ${cause}: native resource custody acquired`);
    const io = new SelfEditSwapIoProcess(custody.fence, "session", custody.root, custody.environment);
    const script = join(custody.root, "tree.js"), pidPath = join(custody.root, "grandchild.pid");
    writeFileSync(script, 'import{spawn}from"node:child_process";import{writeFileSync}from"node:fs";const c=spawn(process.execPath,["--no-env-file","-e","setInterval(()=>{},1000)"],{stdio:"ignore",detached:true});writeFileSync("grandchild.pid",String(c.pid));c.unref();console.log("ready");setInterval(()=>{},1000);');
    const controller = new AbortController();
    const timer = cause === "cancel" ? setInterval(() => { try { readFileSync(pidPath); controller.abort(); } catch {} }, 25) : undefined;
    let failure: unknown;
    try { await io.run(process.execPath, ["--no-env-file", script], controller.signal, cause === "timeout" ? 2000 : 10000); }
    catch (error) { failure = error; }
    finally { clearInterval(timer); }
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("swap_io_stopped_or_unconfirmed");
    console.info(`I/O ${cause}: native run returned after stop`);
    const pid = Number(readFileSync(pidPath, "utf8")); let alive = true;
    try { process.kill(pid, 0); } catch { alive = false; }
    expect(alive).toBe(false);
    const directory = join(custody.root, "io-effects"), receiptName = readdirSync(directory).find(name => /^[a-f0-9-]+\.json$/.test(name));
    if (!receiptName) throw new Error("native_receipt_missing");
    expect(JSON.parse(readFileSync(join(directory, receiptName), "utf8"))).toMatchObject({ activeProcesses: 0, jobId: "job", attempt: 1, sessionId: "session" });
    await io.assertStopped();
    console.info(`I/O ${cause}: persisted stop verified`);
    expect((await io.run(process.execPath, ["--no-env-file", "-e", 'console.log("next")'], AbortSignal.timeout(10000), 5000)).exitCode).toBe(0);
    console.info(`I/O ${cause}: next operation confirmed`);
  }, 30000);
  test("an orphan intent with a live exact owner blocks new I/O without launching it", async () => {
    const custody = await swapIoCustody(); cleanup.push(custody.close);
    const io = new SelfEditSwapIoProcess(custody.fence, "session", custody.root, custody.environment), id = randomUUID();
    writeFileSync(join(custody.root, "io-effects", `${id}.intent.json`), JSON.stringify({ operationId: id, jobName: `Local\\selfedit-${id}`, jobId: "job", attempt: 1, sessionId: "session", owner: selfEditProcessIdentity() }));
    let failure: unknown;
    try { await io.run(process.execPath, ["--no-env-file", "-e", 'require("node:fs").writeFileSync("unexpected","x")'], AbortSignal.timeout(10000), 5000); }
    catch (error) { failure = error; }
    expect((failure as Error)?.message).toBe("swap_io_prior_stop_unconfirmed");
    expect(readdirSync(custody.root)).not.toContain("unexpected");
  }, 30000);
});
