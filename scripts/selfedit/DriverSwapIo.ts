/** Installed swap I/O: fixed measured storage closure under the existing actual native fence. */
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { realPorts } from "../SelfEditSwap";
import type { SwapIo } from "./Swap";
import { scriptBundleFiles } from "./Artifacts";
import { NativePromotionFence } from "./Lock";
import { selfEditDriverExecutionSchema, SelfEditDriverExecutionKind } from "./DriverRegistration";
import type { SelfEditDriverExecution } from "./DriverRegistration";
import { sourceWorkerOwnedPath } from "./SourceWorker";
import { swapDigest } from "./SwapFiles";

/** Registration and controller scope remain native owners. This function never acquires or replaces their lease. */
export async function createDriverSwapIo(input: { execution: SelfEditDriverExecution; fence: NativePromotionFence;
  sessionId: string; workingDirectory: string; timeoutMs?: number; signal: AbortSignal }): Promise<SwapIo> {
  try {
    const execution = selfEditDriverExecutionSchema.parse(input.execution), fence = input.fence;
    const sessionId = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).parse(input.sessionId);
    const timeoutMs = input.timeoutMs ?? 15000;
    if (execution.kind !== SelfEditDriverExecutionKind.SelfEdit || !(fence instanceof NativePromotionFence) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000 || process.platform !== "win32" || !process.env["SystemRoot"]) throw new Error();
    const held = structuredClone(fence.receipt), workingDirectory = sourceWorkerOwnedPath(held.deploymentRoot, input.workingDirectory);
    const reference = execution.storageWorker;
    sourceWorkerOwnedPath(held.deploymentRoot, reference.path);
    input.signal.throwIfAborted(); await fence.assert(held);
    if (swapDigest(reference.path) !== reference.digest) throw new Error();
    const bundle = scriptBundleFiles(reference.path);
    // The independently registered Bun may reside outside deployment; manifest entry and companions cannot.
    for (const file of bundle.files) {
      input.signal.throwIfAborted(); await fence.assert(held); await fence.pinFile(file.path);
      if (swapDigest(file.path) !== file.digest) throw new Error();
    }
    input.signal.throwIfAborted(); await fence.assert(held);
    if (!isDeepStrictEqual(fence.receipt, held) || swapDigest(reference.path) !== reference.digest ||
      !isDeepStrictEqual(scriptBundleFiles(reference.path), bundle)) throw new Error();
    return realPorts({ bunProgram: bundle.manifest.runtime.program, storageWorker: bundle.entryPath, storageManifest: reference,
      privateWorkingDirectory: workingDirectory, sessionId, sanitizedEnv: { SystemRoot: process.env["SystemRoot"]! }, fence, timeoutMs });
  } catch { throw new Error("driver_swap_io_unconfirmed"); }
}
