import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exchangeSupervisorPipe } from "../../scripts/selfedit/SupervisorLauncher";
import { SupervisorJournal } from "../../scripts/selfedit/SupervisorJournal";
import { SupervisorPhase } from "../../scripts/selfedit/SupervisorContract";
import { HARNESS_NAME } from "../../packages/core/src/Identity";

/** Real Windows acceptance uses only fresh fixture roots/executables. No application or user DB. */
describe.skipIf(process.platform !== "win32")("Windows external supervisor primitives", () => {
  let binary: string;
  let buildRoot: string;
  let httpEngine: string;
  beforeAll(() => {
    buildRoot = mkdtempSync(join(tmpdir(), "supervisor-native-build-"));
    binary = join(buildRoot, "supervisor-fixture.exe");
    const result = spawnSync("rustc", ["--edition", "2021", "--cfg", "supervisor_fixture", `apps/${HARNESS_NAME}-app/src-tauri/src/supervisor.rs`, "-o", binary], { timeout: 15_000, encoding: "utf8", windowsHide: true });
    if (result.status !== 0) throw new Error(`native fixture compile failed: ${result.stderr}`);
    httpEngine = join(buildRoot, "http-engine.exe");
    const compiled = spawnSync(process.execPath, ["build", "--compile", "tests/scripts/fixtures/SupervisorHttpEngine.ts", "--outfile", httpEngine], { timeout: 15000, encoding: "utf8", windowsHide: true });
    if (compiled.status !== 0) throw new Error("http_fixture_compile_failed");
  });
  afterAll(() => { if (buildRoot) rmSync(buildRoot, { recursive: true, force: true }); });

  async function fixture(run: (f: { root: string; pipe: string; send: (message: string) => Promise<string>; owner: string[] }) => Promise<void>, program?: string) {
    const container = mkdtempSync(join(tmpdir(), "supervisor-windows-"));
    const root = join(container, "private");
    const pipe = `self-edit-fixture-${crypto.randomUUID()}`;
    const create = spawnSync(binary, ["--create-root", root], { timeout: 3000, encoding: "utf8", windowsHide: true });
    expect(create.status).toBe(0);
    const parent = Bun.spawn([binary, "--fixture-launcher", root, pipe, ...(program ? [program] : [])], { env: { SELF_EDIT_UNRELATED_CANARY: "synthetic-unrelated-environment-canary" }, stdout: "ignore", stderr: "pipe" });
    let owner: string[] = [];
    const send = (message: string) => exchangeSupervisorPipe(pipe, message, 1500);
    try {
      expect(await Promise.race([parent.exited, Bun.sleep(3000).then(() => { throw new Error("STALE: fixture_parent"); })])).toBe(0);
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        if (existsSync(join(root, "ready"))) {
          const ready = readFileSync(join(root, "ready"), "utf8").trim();
          if (ready.startsWith("READY ")) { owner = ready.split(" ").slice(1); break; }
          if (ready.startsWith("Error")) throw new Error(ready);
        }
        await Bun.sleep(10);
      }
      expect(owner).toHaveLength(2);
      try { await run({ root, pipe, send, owner }); }
      catch (error) { console.error(readFileSync(join(root, "ready"), "utf8")); throw error; }
    } finally {
      if (owner.length === 2) {
        try { await send("SHUTDOWN"); } catch { /* It may already have stopped or crashed. */ }
        // Exact process creation identity cleanup. Never stop an unrelated process with a recycled PID.
        spawnSync(binary, ["--stop-fixture", ...owner], { timeout: 3000, windowsHide: true });
      }
      if (parent.exitCode === null) { parent.kill(); await parent.exited; }
      rmSync(container, { recursive: true, force: true });
    }
  }

  test("supervisor survives launcher exit and duplicate acceptance starts one writer", () => fixture(async ({ root, pipe, send }) => {
    expect(await send("ACCEPT handoff-1")).toBe("ACCEPTED");
    const identity = await send("STATUS");
    expect(identity).toMatch(/^RUNNING [0-9]+ [0-9]+$/);
    expect(await send("ACCEPT handoff-1")).toBe("ACCEPTED");
    expect(await send("STATUS")).toBe(identity);
    expect(await send("ACCEPT handoff-2")).toBe("BUSY");
    const duplicate = spawnSync(binary, ["--fixture-server", root, pipe], { timeout: 2000, encoding: "utf8", windowsHide: true });
    expect(duplicate.status).not.toBe(0);
    const otherRoot = join(root, "other-deployment");
    expect(spawnSync(binary, ["--create-root", otherRoot], { timeout: 2000, windowsHide: true }).status).toBe(0);
    expect(spawnSync(binary, ["--fixture-server", otherRoot, pipe], { timeout: 2000, windowsHide: true }).status).not.toBe(0);
    expect(await send("STATUS")).toBe(identity);
  }), 15_000);

  test("birth mismatch refuses termination and cancellation closes only owned stdin", () => fixture(async ({ send }) => {
    await send("ACCEPT handoff");
    const identity = await send("STATUS");
    expect(await send("PID_REUSE")).toBe("REFUSED");
    expect(await send("STATUS")).toBe(identity);
    expect(await send("CANCEL")).toBe("STOPPED");
    expect(await send("CANCEL")).toBe("STOPPED");
    expect(await send("STATUS")).toBe("IDLE");
    // Replayed acceptance after cancellation cannot resurrect the writer.
    expect(await send("ACCEPT handoff")).toBe("ACCEPTED");
    expect(await send("STATUS")).toBe("IDLE");
  }), 15_000);

  test("native sanitized environment supports SQLite and ephemeral HTTP without inheriting unrelated values", () => fixture(async ({ root, send }) => {
    expect(await send("ACCEPT http-fixture")).toBe("ACCEPTED");
    const deadline = Date.now() + 3000;
    const ready = join(root, "http-fixture.ready.json");
    while (!existsSync(ready) && Date.now() < deadline) await Bun.sleep(10);
    expect(existsSync(ready)).toBe(true);
    const { port } = JSON.parse(readFileSync(ready, "utf8")) as { port: number };
    const response = await fetch(`http://127.0.0.1:${port}`, { signal: AbortSignal.timeout(1000) });
    expect(await response.json()).toEqual({ databaseReady: true, unrelatedEnvironmentAbsent: true });
    expect(await send("CANCEL")).toBe("STOPPED");
    expect(await send("STATUS")).toBe("IDLE");
    expect(JSON.parse(readFileSync(join(root, "http-fixture.stopped.json"), "utf8"))).toEqual({ databaseClosed: true, serverClosed: true });
  }, httpEngine), 15000);

  test("kernel pipe and durable files have protected current-user and SYSTEM DACLs", () => fixture(async ({ root, send, owner }) => {
    await send("ACCEPT handoff");
    const journalPath = join(root, "deployment.journal");
    const assertRestricted = () => {
      for (const [command, path] of [["--verify-root", root], ...(existsSync(journalPath) ? [["--verify-file", journalPath]] : [])]) {
        const proof = spawnSync(binary, [command!, path!], { timeout: 2000, encoding: "utf8", windowsHide: true });
        if (proof.status !== 0) throw new Error("native_acl_proof_failed");
      }
    };
    const journal = new SupervisorJournal(journalPath, assertRestricted);
    journal.append({ receiptId: "fixture-receipt", request: { deploymentId: "fixture", jobId: "fixture", attempt: 1, leaseGeneration: 1, requestId: "fixture-request", deadline: Date.now() + 5000, artifactDigest: "a".repeat(64), credentialRef: "credential:fixture" }, owner: { pid: Number(owner[0]), createdAt: owner[1]! }, revision: 1, phase: SupervisorPhase.Accepted, cancelRequestId: null });
    assertRestricted();
    const pipeAcl = await send("PIPE_ACL");
    expect(pipeAcl).toMatch(/D:P/);
    expect(pipeAcl.match(/\(A;/g)).toHaveLength(2);
    expect(pipeAcl).toContain(";;;SY)");
    expect(pipeAcl).toMatch(/;;;S-1-(?:5-21|12-1)-[0-9-]+\)/);
    const result = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "$ErrorActionPreference='Stop'; $p=$env:SELF_EDIT_FIXTURE_ROOT; @($p,(Join-Path $p 'owner.lock'),(Join-Path $p 'spawn.intent'),(Join-Path $p 'spawn.result'),(Join-Path $p 'deployment.journal')) | ForEach-Object { $a=Get-Acl -LiteralPath $_; [pscustomobject]@{path=[IO.Path]::GetFileName($_);protected=$a.AreAccessRulesProtected;rules=@($a.Access | ForEach-Object { @{sid=$_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value;type=$_.AccessControlType.ToString();rights=$_.FileSystemRights.ToString()} })} } | ConvertTo-Json -Depth 5 -Compress"], { timeout: 5000, encoding: "utf8", windowsHide: true, env: { SystemRoot: "C:\\Windows", SELF_EDIT_FIXTURE_ROOT: root } });
    if (result.status !== 0) throw new Error(`ACL inspection failed: ${result.stderr}`);
    const rows = JSON.parse(result.stdout) as { protected: boolean; rules: { sid: string; type: string; rights: string }[] }[];
    expect(rows).toHaveLength(5);
    expect(rows[0]?.protected).toBe(true);
    for (const row of rows) {
      expect(row.rules).toHaveLength(2);
      expect(row.rules.every((rule) => rule.type === "Allow" && rule.rights.includes("FullControl") && (rule.sid === "S-1-5-18" || /^S-1-(?:5-21|12-1)-[0-9-]+$/.test(rule.sid)))).toBe(true);
    }
  }), 15_000);

  test("crashed owner plus interrupted spawn blocks a replacement writer", () => fixture(async ({ root, pipe, owner }) => {
    writeFileSync(join(root, "spawn.intent"), "partial");
    const stopped = spawnSync(binary, ["--stop-fixture", ...owner], { timeout: 3000, windowsHide: true });
    expect(stopped.status).toBe(0);
    const restarted = Bun.spawn([binary, "--fixture-server", root, pipe], { env: {}, stdout: "pipe", stderr: "pipe" });
    try {
      const reader = restarted.stdout.getReader();
      const ready = await Promise.race([reader.read(), Bun.sleep(2000).then(() => { throw new Error("STALE: recovery_ready"); })]);
      expect(new TextDecoder().decode(ready.value)).toStartWith("READY ");
      reader.releaseLock();
      expect(await exchangeSupervisorPipe(pipe, "ACCEPT handoff", 1500)).toBe("RECOVERY_REQUIRED");
      expect(await exchangeSupervisorPipe(pipe, "STATUS", 1500)).toBe("RECOVERY_REQUIRED");
      await exchangeSupervisorPipe(pipe, "SHUTDOWN", 1500);
      expect(await restarted.exited).toBe(0);
    } finally { if (restarted.exitCode === null) { restarted.kill(); await restarted.exited; } }
  }), 15_000);

  test.each(["inherited_acl", "reparse_root"])("%s cannot acquire deployment ownership", (kind) => {
    const container = mkdtempSync(join(tmpdir(), "supervisor-refusal-"));
    try {
      let root = container;
      if (kind === "reparse_root") {
        root = join(container, "junction");
        symlinkSync(container, root, "junction");
      }
      const result = spawnSync(binary, ["--fixture-server", root, `self-edit-refusal-${crypto.randomUUID()}`], { timeout: 2000, encoding: "utf8", windowsHide: true });
      expect(result.status).not.toBe(0);
      expect(result.stderr).toContain(kind === "reparse_root" ? "reparse_root" : "unprotected_dacl");
    } finally { rmSync(container, { recursive: true, force: true }); }
  });
});
