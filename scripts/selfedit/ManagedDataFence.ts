/** Final storage IO requires the original source operation to be gone, not merely its Host.dispose result. */
import { isAbsolute, relative, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { observeSelfEditOperation, selfEditProcessIdentity } from "@agent-harness/sessions/selfedit/Process";
import type { SelfEditOperationIntent } from "@agent-harness/sessions/selfedit/Process";
import { NativeManagedOwner } from "./ManagedOwner";
import type { ManagedEngineBirth } from "./ManagedOwner";
import { NativePromotionFence, canonicalSelfEditPath } from "./Lock";
import type { SupervisorRequest } from "./SupervisorContract";

/** A concrete controller/worker fence; no caller-supplied stopped flag or permission callback. */
export class ManagedDataFence {
  private readonly controller: ManagedEngineBirth & { launchId: string };
  private readonly source: ManagedSourceOperation;
  private readonly receipt;
  constructor(private readonly owner: NativeManagedOwner, private readonly fence: NativePromotionFence,
    controller: ManagedEngineBirth & { launchId: string }, source: ManagedSourceOperation) {
    if (!(owner instanceof NativeManagedOwner) || !(fence instanceof NativePromotionFence)) throw new Error("managed_data_custody_required");
    this.controller = structuredClone(controller);
    this.source = structuredClone(source);
    this.receipt = structuredClone(fence.receipt);
    const actual = selfEditProcessIdentity(), expected = this.controller.process;
    if (actual.processId !== expected.pid || actual.creationTime !== expected.createdAt ||
      source.intent.owner.processId !== source.controller.process.pid || source.intent.owner.creationTime !== source.controller.process.createdAt ||
      source.intent.jobId !== this.receipt.jobId || source.intent.attempt !== this.receipt.attempt) throw new Error("managed_data_source_identity_invalid");
    const directory = canonicalSelfEditPath(source.directory);
    const root = canonicalSelfEditPath(join(this.receipt.deploymentRoot, "jobs", this.receipt.jobId, "source", String(this.receipt.attempt)));
    const suffix = relative(root, directory);
    if (suffix === ".." || suffix.startsWith("..\\") || suffix.startsWith("../") || isAbsolute(suffix)) throw new Error("managed_data_source_directory_invalid");
    this.source.directory = directory;
  }
  async assert(request: SupervisorRequest): Promise<void> {
    const identity = structuredClone(request), held = this.receipt;
    if (identity.jobId !== held.jobId || identity.attempt !== held.attempt || identity.deploymentId !== held.deploymentId ||
      identity.leaseGeneration !== held.generation || Date.now() >= identity.deadline) throw new Error("managed_data_fence_stale");
    const signal = AbortSignal.timeout(Math.max(1, Math.min(30000, identity.deadline - Date.now())));
    await this.fence.assert(held);
    if (!isDeepStrictEqual(this.fence.receipt, held) ||
      observeSelfEditOperation(this.source.intent, this.source.directory).state !== "stopped") throw new Error("managed_data_source_stop_unconfirmed");
    // Include interrupted and older source launches, not just the successful receipt selected by the driver.
    const pending = [{ path: join(held.deploymentRoot, "jobs", held.jobId, "source"), depth: 0 }];
    let files = 0;
    while (pending.length) {
      signal.throwIfAborted();
      const directory = pending.pop()!;
      if (directory.depth > 5) throw new Error("managed_data_source_history_invalid");
      canonicalSelfEditPath(directory.path);
      for (const name of readdirSync(directory.path)) {
        signal.throwIfAborted();
        if (++files > 4096) throw new Error("managed_data_source_history_invalid");
        const path = join(directory.path, name), stat = lstatSync(path); canonicalSelfEditPath(path);
        if (stat.isDirectory()) { pending.push({ path, depth: directory.depth + 1 }); continue; }
        if (!name.endsWith(".intent.json")) continue;
        if (!stat.isFile() || stat.size > 16384) throw new Error("managed_data_source_history_invalid");
        const intent = JSON.parse(readFileSync(path, "utf8")) as SelfEditOperationIntent;
        if (name !== `${intent.operationId}.intent.json` || intent.jobId !== held.jobId || intent.sessionId !== this.source.intent.sessionId ||
          !Number.isSafeInteger(intent.attempt) || intent.attempt < 1 || intent.attempt > held.attempt || observeSelfEditOperation(intent, directory.path).state !== "stopped") throw new Error("managed_data_prior_source_stop_unconfirmed");
      }
    }
    signal.throwIfAborted();
    if (!isDeepStrictEqual(this.source.controller, this.controller)) {
      const previous = await this.owner.observeController(this.source.controller.launchId, signal);
      if (previous.kind !== "stopped" || previous.generation !== this.source.controller.generation || !isDeepStrictEqual(previous.process, this.source.controller.process)) throw new Error("managed_data_previous_controller_unconfirmed");
    }
    const observed = await this.owner.observeController(this.controller.launchId, signal);
    // The fixed native query helper can itself be a member. Every other descendant is refused.
    if (observed.kind !== "running" || !isDeepStrictEqual(observed.process, this.controller.process) || observed.generation !== this.controller.generation ||
      observed.queryMembers !== 1 || observed.activeProcesses !== 1 + observed.queryMembers) throw new Error("managed_data_consumers_unconfirmed");
    this.owner.assertLeaseSync({ owner: held.owner, sourceGeneration: held.sourceGeneration, generation: held.generation });
    signal.throwIfAborted();
  }
}
export type ManagedSourceOperation = { directory: string; intent: SelfEditOperationIntent; controller: ManagedEngineBirth & { launchId: string } };
