import { describe, expect, test } from "bun:test";

import { invalidateRuntime, resolveRuntime, type ExecFn, type ResolveDeps, type RuntimeCache } from "../src/Resolve.ts";
import { ScriptLanguage } from "../src/Types.ts";

type Fake = { readonly [command: string]: { readonly code: number | null; readonly stdout: string } };

function deps(over: Partial<ResolveDeps> & { readonly probes?: Fake } = {}): Partial<ResolveDeps> & { calls: string[] } {
  const calls: string[] = [];
  const probes = over.probes ?? {};
  const exec: ExecFn = async (command, args) => {
    const line = [command, ...args].join(" ");
    calls.push(line);
    return probes[line] ?? { code: null, stdout: "" };
  };
  const { probes: _ignored, ...rest } = over;
  return { exec, platform: "linux", env: {}, cache: new Map() as RuntimeCache, which: () => null, exists: () => false, execPath: "/usr/bin/node", calls, ...rest };
}

const GIT = "C:\\Program Files\\Git\\bin\\bash.exe";
const STUB = "C:\\Users\\me\\AppData\\Local\\Microsoft\\WindowsApps\\python.exe";

describe("typescript", () => {
  test("the host is Bun: its own path", async () => {
    const runtime = await resolveRuntime(ScriptLanguage.typescript, deps({ execPath: "/opt/bun" }));
    expect(runtime.argv).toEqual(["/opt/bun"]);
    expect(runtime.extraEnv).toEqual({});
  });
  test("dev host (node): Bun from the PATH", async () => {
    const runtime = await resolveRuntime(ScriptLanguage.typescript, deps({ which: (p) => (p === "bun" ? "/home/me/.bun/bin/bun" : null) }));
    expect(runtime.argv).toEqual(["/home/me/.bun/bin/bun"]);
  });
  test("compiled sidecar: its own path with BUN_BE_BUN", async () => {
    const runtime = await resolveRuntime(ScriptLanguage.typescript, deps({ execPath: "/app/agent-harness-sidecar", exists: () => true }));
    expect(runtime.argv).toEqual(["/app/agent-harness-sidecar"]);
    expect(runtime.extraEnv).toEqual({ BUN_BE_BUN: "1" });
  });
  test("an npm shim (bun.cmd) on the PATH is skipped for the host", async () => {
    const d = deps({ platform: "win32", which: () => "C:\\Users\\me\\AppData\\Roaming\\npm\\bun.cmd", execPath: "C:\\app\\sidecar.exe", exists: () => true });
    const runtime = await resolveRuntime(ScriptLanguage.typescript, d);
    expect(runtime.argv).toEqual(["C:\\app\\sidecar.exe"]);
    expect(runtime.extraEnv).toEqual({ BUN_BE_BUN: "1" });
  });
});

describe("bash", () => {
  test("posix: bash is found", async () => {
    const d = deps({ which: (p) => (p === "bash" ? "/usr/bin/bash" : null), probes: { "/usr/bin/bash --version": { code: 0, stdout: "GNU bash" } } });
    expect((await resolveRuntime(ScriptLanguage.bash, d)).argv).toEqual(["/usr/bin/bash"]);
  });
  test("posix: sh when bash is missing", async () => {
    const d = deps({ which: (p) => (p === "sh" ? "/bin/sh" : null) });
    expect((await resolveRuntime(ScriptLanguage.bash, d)).argv).toEqual(["/bin/sh"]);
  });
  test("windows: Git Bash is picked, System32 bash.exe is never", async () => {
    const d = deps({
      platform: "win32",
      env: { ProgramFiles: "C:\\Program Files", SystemRoot: "C:\\Windows" },
      exists: (p) => p === GIT || p.toLowerCase().includes("system32"),
      which: (p) => (p === "bash" ? "C:\\Windows\\System32\\bash.exe" : null),
      probes: { [`${GIT} --version`]: { code: 0, stdout: "GNU bash" } },
    });
    const runtime = await resolveRuntime(ScriptLanguage.bash, d);
    expect(runtime.argv).toEqual([GIT]);
    expect(d.calls.some((c) => c.toLowerCase().includes("system32"))).toBe(false);
  });
  test("windows without Git Bash: runtime_missing that names Git for Windows", async () => {
    const d = deps({ platform: "win32", env: { ProgramFiles: "C:\\Program Files" }, which: (p) => (p === "bash" ? "C:\\Windows\\System32\\bash.exe" : null), exists: () => true });
    await expect(resolveRuntime(ScriptLanguage.bash, d)).rejects.toMatchObject({ code: "runtime_missing", message: expect.stringContaining("Git for Windows") });
  });
});

describe("python", () => {
  const ok = { code: 0, stdout: "Python 3.12.1\n" };
  test("the Store stub is rejected, python3 is accepted", async () => {
    const d = deps({ probes: { "python3 --version": ok, "python --version": { code: 9009, stdout: "Python was not found" } } });
    expect((await resolveRuntime(ScriptLanguage.python, d)).argv).toEqual(["python3"]);
  });
  test("a stub that exits 0 without Python 3 is rejected", async () => {
    const d = deps({ probes: { "python3 --version": { code: 0, stdout: "Python 2.7.18" }, "python --version": ok } });
    expect((await resolveRuntime(ScriptLanguage.python, d)).argv).toEqual(["python"]);
  });
  test("py -3 is the fallback", async () => {
    const d = deps({ platform: "win32", which: (p) => (p === "python" ? STUB : null), probes: { [`${STUB} --version`]: { code: 1, stdout: "" }, "py -3 --version": ok } });
    expect((await resolveRuntime(ScriptLanguage.python, d)).argv).toEqual(["py", "-3"]);
  });
  test("uv comes first", async () => {
    const d = deps({ probes: { "uv run --no-project python --version": ok, "python3 --version": ok } });
    expect((await resolveRuntime(ScriptLanguage.python, d)).argv).toEqual(["uv", "run", "--no-project", "python"]);
  });
  test("none: runtime_missing that names Python 3 and uv", async () => {
    await expect(resolveRuntime(ScriptLanguage.python, deps())).rejects.toMatchObject({ code: "runtime_missing", message: expect.stringMatching(/Python 3.*uv/) });
  });
});

describe("cache", () => {
  const probes = { "python3 --version": { code: 0, stdout: "Python 3.11.0" } };
  const probesOf = (calls: string[]): number => calls.filter((c) => c === "python3 --version").length;
  test("kept until a failed run drops it", async () => {
    const d = deps({ probes });
    await resolveRuntime(ScriptLanguage.python, d);
    await resolveRuntime(ScriptLanguage.python, d);
    expect(probesOf(d.calls)).toBe(1);
    invalidateRuntime(ScriptLanguage.python, d.cache);
    await resolveRuntime(ScriptLanguage.python, d);
    expect(probesOf(d.calls)).toBe(2);
  });
  test("an entry older than the TTL is detected again", async () => {
    let now = 0;
    const d = deps({ now: () => now, ttlMs: 1000, probes });
    await resolveRuntime(ScriptLanguage.python, d);
    now = 2000;
    await resolveRuntime(ScriptLanguage.python, d);
    expect(probesOf(d.calls)).toBe(2);
  });
});
