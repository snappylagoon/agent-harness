import { expect, test } from "bun:test";
import { deferred } from "@agent-harness/core/Async";
import { runManagedBuildStage } from "@agent-harness/app-scripts/BuildStage";
import { resolve, join } from "node:path";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

test("normal build completion does not request tree cleanup", async () => {
  let calls = 0;
  await runManagedBuildStage({ exited: Promise.resolve(0), async stopTree() { calls++; } }, "normal", 1000);
  expect(calls).toBe(0);
});

test.skipIf(process.platform !== "win32").each(["normal", "deadline"] as const)("retained Windows build owner confirms %s without an app", async scenario => {
  const systemRoot = process.env.SystemRoot!;
  const child = Bun.spawn([join(systemRoot, "System32/WindowsPowerShell/v1.0/powershell.exe"), "-NoProfile", "-NonInteractive", "-File", resolve(`apps/${HARNESS_NAME}-app/scripts/ManagedBuildProcess.ps1`), "-Program", process.execPath, "-WorkingDirectory", process.cwd(), "-ArgumentsBase64", Buffer.from(JSON.stringify(["-e", scenario === "normal" ? "process.exit(0)" : "setInterval(()=>{},1000)"])).toString("base64")], { env: { SystemRoot: systemRoot }, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
  const result = runManagedBuildStage({ exited: child.exited, async stopTree() {
    child.stdin.write("STOP\n"); child.stdin.end();
    if (await child.exited !== 124) throw new Error("tree_stop_unconfirmed");
  } }, "native_control", scenario === "normal" ? 10000 : 1000);
  if (scenario === "normal") await result;
  else await expect(result).rejects.toThrow("managed_desktop_build_deadline_native_control");
  expect(await new Response(child.stderr).text()).toBe("");
  expect(await new Response(child.stdout).text()).toBe("");
}, 30000);

test.each([
  ["late_zero", "managed_desktop_build_deadline_control"],
  ["taskkill_failure", "managed_desktop_build_cleanup_unconfirmed_control"],
  ["cleanup_timeout", "managed_desktop_build_cleanup_unconfirmed_control"],
] as const)("%s cannot settle a timed-out build as success", async (scenario, error) => {
  const exit = deferred<number>();
  let calls = 0;
  const pending = runManagedBuildStage({ exited: exit.promise, async stopTree() {
    calls++;
    if (scenario === "taskkill_failure") throw new Error("taskkill_failed");
    if (scenario === "cleanup_timeout") return deferred<void>().promise;
    exit.resolve(0);
  } }, "control", 1, 10);
  await expect(pending).rejects.toThrow(error);
  expect(calls).toBe(1);
});
