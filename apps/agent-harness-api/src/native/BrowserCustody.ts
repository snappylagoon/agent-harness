/** Fixed native assertion transport. Credentials travel only through private child stdin. */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { z } from "zod";
import type { BrowserControllerBootstrap, BrowserControllerReference } from "@agent-harness/protocol/BrowserAutomation";

export const NATIVE_OWNER_REF_ENV = "AGENT_HARNESS_NATIVE_OWNER_REF";
export const BROWSER_BOOTSTRAP_ENV = "AGENT_HARNESS_BROWSER_CONTROLLER_BOOTSTRAP";
const ownerSchema = z.strictObject({ program: z.string().min(1), program_digest: z.string().regex(/^[a-f0-9]{64}$/), pipe_name: z.string().regex(/^[A-Za-z0-9-]{1,120}-browser$/), owner: z.strictObject({ pid: z.number().int().positive().safe(), created_at: z.string().regex(/^[0-9]{1,24}$/) }) });
export type BrowserNativeAssertion = (bootstrap: BrowserControllerBootstrap) => Promise<boolean>;

export async function createBrowserNativeAssertion(encoded: string): Promise<BrowserNativeAssertion> {
  const owner = ownerSchema.parse(JSON.parse(encoded));
  if (process.platform !== "win32" || !isAbsolute(owner.program)) throw new Error("browser_native_owner_unavailable");
  // The actual owner retains this image's file pin for its lifetime. Verify that same measured image.
  const info = await lstat(owner.program);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 64 * 1024 * 1024) throw new Error("browser_native_owner_unavailable");
  const program = await readFile(owner.program, { signal: AbortSignal.timeout(5000) });
  if (createHash("sha256").update(program).digest("hex") !== owner.program_digest) throw new Error("browser_native_owner_unavailable");
  return async (input) => {
    const bootstrap = { controllerInstanceId: input.controllerInstanceId, controllerEpoch: input.controllerEpoch, capability: input.capability };
    const frame = `ASSERT ${Buffer.from(bootstrap.controllerInstanceId).toString("hex")} ${bootstrap.controllerEpoch} ${bootstrap.capability}`;
    return await new Promise<boolean>((resolve) => {
      let output = ""; let invalid = false; let settled = false;
      const child = spawn(owner.program, ["--owner-request", owner.pipe_name, String(owner.owner.pid), owner.owner.created_at, "3000"], { env: {}, windowsHide: true, stdio: ["pipe", "pipe", "ignore"] });
      const timer = setTimeout(() => { invalid = true; child.kill(); finish(false); }, 4000);
      const finish = (result: boolean) => { if (!settled) { settled = true; clearTimeout(timer); resolve(result); } };
      child.on("error", () => finish(false));
      child.stdout.on("data", (bytes: Buffer) => { output += bytes.toString("utf8"); if (output.length > 1024) { invalid = true; child.kill(); } });
      child.stdin.on("error", () => { invalid = true; });
      child.on("close", (code) => finish(!invalid && code === 0 && output.trim() === `ACTIVE ${Buffer.from(bootstrap.controllerInstanceId).toString("hex")} ${bootstrap.controllerEpoch}`));
      child.stdin.end(frame);
    });
  };
}

export function privateBrowserLifecycle(bridge: { install(value: BrowserControllerBootstrap): void; revoke(reference: BrowserControllerReference): void; assert(reference: BrowserControllerReference): Promise<{ active: boolean; controllerInstanceId: string; controllerEpoch: number }> }, native: BrowserNativeAssertion) {
  let retained: BrowserControllerBootstrap | null = null;
  let revision = 0;
  return {
    async install(input: BrowserControllerBootstrap, signal: AbortSignal) {
      const current = ++revision;
      const value = Object.freeze({ controllerInstanceId: input.controllerInstanceId, controllerEpoch: input.controllerEpoch, capability: input.capability });
      signal.throwIfAborted();
      if (!(await native(value))) throw new Error("browser_native_owner_unavailable");
      signal.throwIfAborted();
      if (current !== revision) throw new Error("browser_native_owner_unavailable");
      bridge.install(value); retained = value;
    },
    revoke(reference: BrowserControllerReference) {
      revision++;
      if (retained?.controllerInstanceId === reference.controllerInstanceId && retained.controllerEpoch === reference.controllerEpoch) retained = null;
      bridge.revoke(reference);
    },
    assert: (reference: BrowserControllerReference) => bridge.assert(reference),
    async assertLive(reference: BrowserControllerReference) {
      const value = retained;
      const active = value !== null && value.controllerInstanceId === reference.controllerInstanceId && value.controllerEpoch === reference.controllerEpoch && await native(value) && retained === value;
      return { active, controllerInstanceId: reference.controllerInstanceId, controllerEpoch: reference.controllerEpoch };
    },
  };
}
