import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { cleanupComposer } from "./ComposerCleanup";

// Pure cleanup ownership policy: no window or desktop interaction.
test.each([false, true])("cleanup requires verified ownership (%s)", async owned => {
  const actions: string[] = [];
  await cleanupComposer(owned, { async quit() { actions.push("quit"); }, stopObserver() { actions.push("stop observer"); } });
  expect(actions).toEqual(owned ? ["quit", "stop observer"] : ["stop observer"]);
});
test("a busy attached app rejected before selection remains open", async () => {
  const actions: string[] = [];
  const attempt = async () => {
    try { throw new Error("unfinished turn"); }
    finally { await cleanupComposer(false, { async quit() { actions.push("quit"); }, stopObserver() { actions.push("stop observer"); } }); }
  };
  await expect(attempt()).rejects.toThrow("unfinished turn");
  expect(actions).toEqual(["stop observer"]);
});
test("owned Quit failure still stops only the run's observer and propagates failure", async () => {
  let stopped = 0;
  await expect(cleanupComposer(true, { async quit() { throw new Error("quit refused"); }, stopObserver() { stopped++; } })).rejects.toThrow("quit refused");
  expect(stopped).toBe(1);
});

describe.skipIf(process.platform !== "win32")("Send authorization at the final invocation boundary", () => {
  test("failure during pending work, stale and mismatched grants never invoke", async () => {
    const child = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      join(import.meta.dir, "ComposerAuthorityRegression.ps1")], { stdout: "pipe", stderr: "pipe", windowsHide: true });
    const timer = setTimeout(() => child.kill(), 15_000);
    try {
      const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
      expect({ code, out: out.trim(), err: err.trim() }).toEqual({ code: 0, out: "authorization regression passed", err: "" });
    } finally { clearTimeout(timer); }
  }, 20_000);
});
