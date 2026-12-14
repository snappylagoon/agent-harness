import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";

describe.skipIf(process.platform !== "win32")("Windows managed engine job and private stdio", () => {
  let build: string; let binary: string; let desktopProbe: string;
  beforeAll(() => {
    build = mkdtempSync(join(tmpdir(), "managed-probe-build-")); binary = join(build, "probe.exe");
    const compiled = spawnSync("rustc", ["--edition", "2021", "tests/scripts/fixtures/ManagedEngineProbe.rs", "-o", binary], { timeout: 15000, windowsHide: true, encoding: "utf8" });
    if (compiled.status !== 0) throw new Error(compiled.stderr);
    desktopProbe=join(build,"desktop.exe");
    const desktop=spawnSync("rustc",["--edition","2021","tests/scripts/fixtures/DesktopCustodyProbe.rs","-o",desktopProbe],{timeout:15000,windowsHide:true,encoding:"utf8"});
    if(desktop.status!==0)throw new Error(desktop.stderr);
  });
  afterAll(() => { if (build) rmSync(build, { recursive: true, force: true }); });
  test("desktop guard refuses live/foreign/birth reuse and rebinds only the stopped same image; TCP peer uses exact birth",()=>{
    const parent=selfEditProcessIdentity();
    const result=spawnSync(desktopProbe,[String(parent.processId),parent.creationTime],{timeout:5000,env:{},windowsHide:true,encoding:"utf8"});
    expect(result.status).toBe(0);expect(result.stdout.trim()).toBe("DESKTOP_GUARD_OK");
  });
  async function fixture(run: (f: { root: string; child: Bun.Subprocess<"pipe", "pipe", "pipe">; line: () => Promise<string>; send: (text: string) => Promise<string>; port: number }) => Promise<void>) {
    const container = mkdtempSync(join(tmpdir(), "managed-probe-")); const root = join(container, "private");
    expect(spawnSync(binary, ["--create-root", root], { timeout: 2000, windowsHide: true }).status).toBe(0);
    const child = Bun.spawn([binary, root, process.execPath, resolve("tests/scripts/fixtures/ManagedEngineChild.ts")], { env: { SELF_EDIT_UNRELATED_CANARY: "synthetic-parent-value" }, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
    const reader = child.stdout.getReader(); let pending = "";
    const line = async () => {
      const end = Date.now() + 10000;
      while (!pending.includes("\n")) {
        const chunk = await Promise.race([reader.read(), Bun.sleep(Math.max(1, end - Date.now())).then(() => { throw new Error("STALE: managed fixture response"); })]);
        if (chunk.done) throw new Error(`managed_fixture_exited:${await new Response(child.stderr).text()}`);
        pending += new TextDecoder().decode(chunk.value);
      }
      const at = pending.indexOf("\n"); const value = pending.slice(0, at); pending = pending.slice(at + 1); return value;
    };
    const send = async (text: string) => { child.stdin.write(`${text}\n`); await child.stdin.flush(); return line(); };
    try { const ready = JSON.parse(await line()) as { event: string; port: number }; expect(ready.event).toBe("listening"); await run({ root, child, line, send, port: ready.port }); }
    finally {
      if (child.exitCode === null) { child.stdin.end(); await Promise.race([child.exited, Bun.sleep(4000).then(() => child.kill())]); }
      reader.releaseLock();
      rmSync(container, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
  test("birth is durable before execution and HTTP runs in private cwd without inherited or dotenv values", () => fixture(async (f) => {
    const response = await fetch(`http://127.0.0.1:${f.port}`, { headers: { authorization: "Bearer synthetic-managed-private-canary" }, signal: AbortSignal.timeout(1000) });
    expect(await response.json()).toEqual({ databaseReady: true, cwdValid: true, inheritedCanaryAbsent: true, dotenvCanaryAbsent: true });
    expect(await f.send("WRONG_BIRTH")).toBe("REFUSED");
    expect(await f.send("STOP")).toBe("STOPPED 0");
    expect(await f.child.exited).toBe(0);
    expect(existsSync(join(f.root, "clean-stop.json"))).toBe(true);
  }), 20000);
  test("stop confirms zero kernel job processes including an inherited descendant", () => fixture(async (f) => {
    expect(JSON.parse(await f.send(JSON.stringify({ kind: "spawn_descendant", request_id: "descendant" }))).ok).toBe(true);
    const end = Date.now() + 2000;
    while (!existsSync(join(f.root, "grandchild.ready")) && Date.now() < end) await Bun.sleep(10);
    expect(existsSync(join(f.root, "grandchild.ready"))).toBe(true);
    expect(Number((await f.send("COUNT")).split(" ")[1])).toBeGreaterThanOrEqual(2);
    expect(await f.send("STOP")).toBe("STOPPED 0");
  }), 20000);
  test("owner crash kills its job before recovery accepts a stopped observation", () => fixture(async (f) => {
    const born = JSON.parse(readFileSync(join(f.root, "born.json"), "utf8")) as { jobName: string };
    f.child.kill(); await f.child.exited;
    const end = Date.now() + 3000; let observed = "UNKNOWN";
    while (Date.now() < end) {
      const result = spawnSync(binary, ["--observe-job", born.jobName], { timeout: 1000, windowsHide: true, encoding: "utf8" }); observed = result.stdout.trim();
      if (observed === "STOPPED") break; await Bun.sleep(20);
    }
    expect(observed).toBe("STOPPED");
  }), 20000);
});
