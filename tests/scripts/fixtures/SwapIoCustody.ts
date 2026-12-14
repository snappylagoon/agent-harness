import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NativePromotionFence } from "../../../scripts/selfedit/Lock";

let build: string | undefined;
export async function swapIoCustody() {
  if (!build) {
    build = mkdtempSync(join(tmpdir(), "swap-io-native-build-"));
    const compiled = Bun.spawnSync(["rustc", "--edition", "2021", "scripts/selfedit/PromotionLease.rs", "-o", join(build, "owner.exe")], { timeout: 20000, windowsHide: true });
    if (compiled.exitCode !== 0) throw new Error(compiled.stderr.toString());
  }
  const container = mkdtempSync(join(tmpdir(), "swap-io-custody-")), root = join(container, "deployment");
  const fence = await NativePromotionFence.acquire(join(build, "owner.exe"), container, root, { jobId: "job", attempt: 1, deploymentId: "fixture" });
  const environment: Record<string, string> = {};
  for (const name of ["PATH", "SystemRoot", "TEMP", "TMP"]) if (process.env[name] !== undefined) environment[name] = process.env[name]!;
  return { root, fence, environment, binary: join(build, "owner.exe"), close: async () => { await fence.release(); rmSync(container, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } };
}
export function closeSwapIoBuild() { if (build) { rmSync(build, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); build = undefined; } }
