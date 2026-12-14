import { expect, test } from "bun:test";
import { join, parse } from "node:path";

test.each(["system_root_only", "hostile_path"] as const)("Windows birth identity uses the actual OS process with %s", async mode => {
  if (process.platform !== "win32") return;
  const systemRoot = process.env.SystemRoot!;
  const environment: Record<string, string> = { SystemRoot: systemRoot };
  if (mode === "hostile_path") environment.PATH = join(systemRoot, "unrelated-empty-path");
  const source = 'import{selfEditProcessIdentity}from"@agent-harness/sessions/selfedit/Process";console.log(JSON.stringify(selfEditProcessIdentity()));for await(const _ of Bun.stdin.stream())break;';
  const child = Bun.spawn([process.execPath, "--no-env-file", "-e", source], { cwd: process.cwd(), env: environment, stdout: "pipe", stderr: "pipe", stdin: "pipe", timeout: 20000 });
  const reader = child.stdout.getReader(), until = setTimeout(() => child.kill(), 15000);
  try {
    let output = "";
    while (!output.includes("\n")) { const chunk = await reader.read(); if (chunk.done) throw new Error("Identity worker exited before OS metadata"); output += new TextDecoder().decode(chunk.value); }
    const identity = JSON.parse(output.trim()) as { processId: number; creationTime: string };
    const powershell = join(systemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const observed = Bun.spawnSync([powershell, "-NoProfile", "-NonInteractive", "-Command", "[Console]::Write([Diagnostics.Process]::GetProcessById(" + child.pid + ").StartTime.ToFileTimeUtc())"], { env: { SystemRoot: systemRoot, SystemDrive: parse(systemRoot).root.slice(0, -1) }, stdout: "pipe", stderr: "pipe", timeout: 10000, windowsHide: true });
    expect(observed.exitCode).toBe(0);
    expect(identity).toEqual({ processId: child.pid, creationTime: observed.stdout.toString().trim() });
    expect(identity.creationTime).toMatch(/^\d+$/);
    child.stdin.write("stop\n"); child.stdin.end(); expect(await child.exited).toBe(0);
  } finally { clearTimeout(until); if (child.exitCode === null) { child.kill(); await child.exited; } reader.releaseLock(); }
}, 25000);

test("missing OS root never invents a process birth", () => {
  if (process.platform !== "win32") return;
  const child = Bun.spawnSync([process.execPath, "--no-env-file", "-e", 'delete process.env.SystemRoot;import("@agent-harness/sessions/selfedit/Process").then(({selfEditProcessIdentity})=>{try{selfEditProcessIdentity();process.exit(1)}catch{console.log("refused")}})'], { env: { SystemRoot: process.env.SystemRoot! }, stdout: "pipe", stderr: "pipe", timeout: 15000, windowsHide: true });
  expect(child.exitCode).toBe(0); expect(child.stdout.toString().trim()).toBe("refused");
});
