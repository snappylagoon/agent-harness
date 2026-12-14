/** Concrete S6 role/control adapter over the single retained native owner. No lease acquisition or HTTP stop inference. */
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { selfEditCallerOf } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core";
import { NativeManagedOwner } from "./ManagedOwner";
import type { ManagedEngineBirth } from "./ManagedOwner";
import { ManagedDataFence } from "./ManagedDataFence";
import type { ManagedSourceOperation } from "./ManagedDataFence";
import { NativePromotionFence, canonicalSelfEditPath } from "./Lock";
import { SwapFacts } from "./SwapFiles";
import { swapArtifactInvocation, swapPlanSchema, storageWitnessSchema, SwapArtifactKind } from "./Swap";
import type { FreezeProof, OwnedObservation, PrivateEndpoint, SwapOwner, SwapPlan } from "./Swap";
import { sameSupervisorIdentity } from "./SupervisorContract";
import type { SupervisorIdentity, SupervisorProcessIdentity, SupervisorRequest } from "./SupervisorContract";

const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/);
const processSchema = z.strictObject({ pid: z.number().int().positive().safe(), createdAt: z.string().regex(/^[0-9]{1,24}$/) });
const birthSchema = z.strictObject({ generation: z.number().int().positive().safe(), process: processSchema });
const bindingSchema = z.strictObject({ launchId: id, connectionRef: id, credentialRef: id, birth: birthSchema });
const launchSchema = bindingSchema.omit({ birth: true }).extend({ program: z.string(), args: z.array(z.string()), workingDirectory: z.string(), previousWorker: id }).strict();
const stopSchema = z.strictObject({ birth: birthSchema, acceptedUserWrites: z.boolean() });
const freezeSchema = z.strictObject({ process: processSchema, witness: storageWitnessSchema, workerId: id });
const freezeIntentSchema = z.strictObject({ requestId: id, deadline: z.number().int().positive().safe() });
type Role = "previous" | "candidate";
type Binding = z.infer<typeof bindingSchema>;
export type NativeSwapOwnerOptions = {
  native: NativeManagedOwner; fence: NativePromotionFence; plan: SwapPlan; caller: AiCaller;
  controller: ManagedEngineBirth & { launchId: string }; source: ManagedSourceOperation;
  previous: Binding; credentialRef: string; workingDirectory: string;
};

export class NativeSwapOwner implements SwapOwner {
  private readonly plan: SwapPlan;
  private readonly caller: AiCaller;
  private readonly held;
  private readonly cwd: string;
  private readonly credentialRef: string;
  private readonly data: ManagedDataFence;
  private readonly facts: SwapFacts;
  private constructor(private readonly native: NativeManagedOwner, options: NativeSwapOwnerOptions) {
    this.plan = swapPlanSchema.parse(options.plan); this.caller = selfEditCallerOf({ callerId: options.caller.id, callerKind: options.caller.kind });
    this.held = structuredClone(options.fence.receipt); this.cwd = canonicalSelfEditPath(options.workingDirectory);
    this.credentialRef = id.parse(options.credentialRef);
    this.data = new ManagedDataFence(native, options.fence, options.controller, options.source);
    const root = join(this.plan.root, "native-owner"); mkdirSync(root, { recursive: true, mode: 0o700 });
    const scope = { plan: this.plan, held: this.held, caller: this.caller, cwd: this.cwd, credentialRef: this.credentialRef };
    this.facts = new SwapFacts(root, createHash("sha256").update(JSON.stringify(scope)).digest("hex"), () => this.assertRestricted());
    this.facts.write("previous_initial", "result", options.previous, bindingSchema);
  }
  static async open(input: NativeSwapOwnerOptions, signal: AbortSignal): Promise<NativeSwapOwner> {
    // Detach every caller-owned record before the first native await.
    const options = { ...input, plan: swapPlanSchema.parse(input.plan), caller: selfEditCallerOf({ callerId: input.caller.id, callerKind: input.caller.kind }),
      previous: bindingSchema.parse(input.previous), controller: structuredClone(input.controller), source: structuredClone(input.source) };
    if (!(options.native instanceof NativeManagedOwner) || !(options.fence instanceof NativePromotionFence)) throw new Error("native_swap_custody_required");
    await options.fence.assert(options.plan);
    const roots = await options.native.roots(signal);
    if (canonicalSelfEditPath(roots.deploymentRoot) !== canonicalSelfEditPath(options.fence.receipt.deploymentRoot) ||
      roots.sourceFileId !== options.fence.receipt.sourceFileId || roots.deploymentFileId !== options.fence.receipt.deploymentFileId) throw new Error("native_swap_roots_changed");
    for (const path of [options.plan.root, options.workingDirectory, options.plan.database.path]) {
      const suffix = relative(roots.deploymentRoot, canonicalSelfEditPath(path));
      if (suffix === ".." || suffix.startsWith("..\\") || suffix.startsWith("../") || isAbsolute(suffix)) throw new Error("native_swap_foreign_path");
    }
    const owner = new NativeSwapOwner(options.native, options);
    owner.assertLease(options.plan);
    return owner;
  }
  assertLease(identity: SupervisorIdentity): void {
    if (!sameSupervisorIdentity(identity, this.plan) || this.plan.leaseGeneration !== this.held.generation) throw new Error("native_swap_identity_stale");
    this.native.assertLeaseSync({ owner: this.held.owner, sourceGeneration: this.held.sourceGeneration, generation: this.held.generation });
  }
  assertRestricted(): void { this.assertLease(this.plan); canonicalSelfEditPath(this.plan.root); canonicalSelfEditPath(this.cwd); }
  async assertDataFence(request: SupervisorRequest): Promise<void> { this.assertLease(request); await this.data.assert(request); }
  private slot(role: Role): string {
    return role === "candidate" ? "candidate" : this.facts.read("previous_launch", "intent", launchSchema) ? "previous" : "previous_initial";
  }
  /** Token-free launch reference for the driver's separate continuity/ACK owner. */
  async connection(role: Role, signal: AbortSignal): Promise<Binding | null> {
    const slot = this.slot(role);
    const saved = this.facts.read(slot === "previous_initial" ? slot : `${slot}_launch`, "result", bindingSchema);
    if (saved) return saved;
    const intent = this.facts.read(`${slot}_launch`, "intent", launchSchema);
    if (!intent) return null;
    const birth = await this.native.queryLaunch(intent.launchId, signal);
    return this.facts.write(`${slot}_launch`, "result", { launchId: intent.launchId, connectionRef: intent.connectionRef, credentialRef: intent.credentialRef,
      birth: { generation: birth.generation, process: birth.process } }, bindingSchema);
  }
  private async state(binding: Binding, signal: AbortSignal) {
    const reply = await this.native.control(binding.launchId, { request_id: randomUUID(), receipt_id: binding.connectionRef, generation: binding.birth.generation,
      deadline: Date.now() + 10000, kind: "observe" }, signal);
    if (!reply.ok || reply.kind !== "observe") throw new Error("native_swap_admission_unknown");
    return reply.data;
  }
  async observe(role: Role, signal: AbortSignal): Promise<OwnedObservation> {
    try {
      this.assertLease(this.plan);
      const binding = await this.connection(role, signal);
      if (!binding) return { kind: "absent" };
      const observed = await this.native.observe(binding.launchId, signal);
      if (observed.kind === "unknown" || observed.generation !== binding.birth.generation || !isDeepStrictEqual(observed.process, binding.birth.process)) return { kind: "unknown" };
      if (observed.kind === "stopped") {
        const stopped = this.facts.read(`${this.slot(role)}_stop`, "result", stopSchema);
        return stopped && isDeepStrictEqual(stopped.birth, binding.birth) ? { kind: "stopped", process: observed.process, acceptedUserWrites: stopped.acceptedUserWrites } : { kind: "unknown" };
      }
      const state = await this.state(binding, signal);
      if (state.phase === "opening" || state.build_id !== this.plan[role].buildId) return { kind: "unknown" };
      return { kind: "running", process: observed.process, launchId: binding.launchId, admission: state.phase, acceptedUserWrites: state.accepted_user_writes };
    } catch { return { kind: "unknown" }; }
  }
  async stop(role: Role, expected: SupervisorProcessIdentity, signal: AbortSignal): Promise<"stopped" | "unknown"> {
    const process = processSchema.parse(expected);
    try {
      this.assertLease(this.plan); const binding = await this.connection(role, signal);
      if (!binding || !isDeepStrictEqual(binding.birth.process, process)) return "unknown";
      const operation = `${this.slot(role)}_stop`;
      let intent = this.facts.read(operation, "intent", stopSchema);
      if (!intent) {
        const state = await this.state(binding, signal);
        if (state.phase === "opening") return "unknown";
        intent = this.facts.write(operation, "intent", { birth: binding.birth, acceptedUserWrites: state.accepted_user_writes }, stopSchema);
      }
      if (!isDeepStrictEqual(intent.birth, binding.birth)) return "unknown";
      await this.native.stop(binding.launchId, process, signal);
      const observed = await this.native.observe(binding.launchId, signal);
      if (observed.kind !== "stopped" || observed.generation !== binding.birth.generation || !isDeepStrictEqual(observed.process, process)) return "unknown";
      this.facts.write(operation, "result", intent, stopSchema); return "stopped";
    } catch { return "unknown"; }
  }
  async freeze(credentialRef: string, operationId: string, signal: AbortSignal): Promise<FreezeProof> {
    this.assertLease(this.plan);
    if (credentialRef !== this.credentialRef) throw new Error("native_swap_credential_reference_invalid");
    const savedRequest = this.facts.read("freeze", "intent", freezeIntentSchema);
    if (savedRequest && savedRequest.requestId !== operationId) throw new Error("native_swap_freeze_identity_changed");
    const before = this.facts.read("freeze", "result", freezeSchema); if (before) return { process: before.process, witness: before.witness };
    const binding = await this.connection("previous", signal); if (!binding) throw new Error("native_swap_previous_unknown");
    const request = savedRequest ?? this.facts.write("freeze", "intent", { requestId: id.parse(operationId), deadline: Date.now() + 30000 }, freezeIntentSchema);
    const reply = await this.native.control(binding.launchId, { request_id: request.requestId, receipt_id: binding.connectionRef, generation: binding.birth.generation,
      deadline: request.deadline, kind: "freeze", caller: this.caller, artifact_digest: this.plan.candidate.digest }, signal);
    if (!reply.ok || reply.kind !== "freeze") throw new Error("native_swap_freeze_unconfirmed");
    const witness = reply.data.witness;
    const frozen = this.facts.write("freeze", "result", { process: binding.birth.process, workerId: reply.data.worker_id,
      witness: { eventSeq: witness.event_seq, eventId: witness.event_id, schemaVersion: witness.schema_version } }, freezeSchema);
    return { process: frozen.process, witness: frozen.witness };
  }
  async frozen(operationId: string, signal: AbortSignal): Promise<FreezeProof | null> {
    const request = this.facts.read("freeze", "intent", freezeIntentSchema);
    return request?.requestId === operationId ? this.freeze(this.credentialRef, operationId, signal) : null;
  }
  async launch(role: Role, launchId: string, program: string, args: readonly string[], signal: AbortSignal): Promise<OwnedObservation> {
    this.assertLease(this.plan);
    const path = role === "previous" ? this.plan.previous.path : this.plan.candidate.kind === SwapArtifactKind.Compiled
      ? join(this.plan.root, "artifacts", `${this.plan.candidate.digest}.exe`) : join(this.plan.root, "artifacts", this.plan.candidate.digest, basename(this.plan.candidate.path));
    const invocation = swapArtifactInvocation(this.plan[role], path);
    if (program !== invocation.program || !isDeepStrictEqual([...args], invocation.args)) throw new Error("native_swap_launch_scope_invalid");
    const frozen = this.facts.read("freeze", "result", freezeSchema);
    if (!frozen) throw new Error("native_swap_retiring_worker_unconfirmed");
    const operation = `${role}_launch`;
    const intent = this.facts.write(operation, "intent", { launchId: id.parse(launchId), program, args: [...args], workingDirectory: this.cwd,
      connectionRef: `launch:${createHash("sha256").update(launchId).digest("hex")}`, credentialRef: this.credentialRef, previousWorker: frozen.workerId }, launchSchema);
    if (!this.facts.read(operation, "result", bindingSchema)) {
      const birth = await this.native.launch({ ...intent, purpose: "job" }, signal);
      this.facts.write(operation, "result", { launchId: intent.launchId, connectionRef: intent.connectionRef, credentialRef: intent.credentialRef,
        birth: { generation: birth.generation, process: birth.process } }, bindingSchema);
    }
    return this.observe(role, signal);
  }
  async endpoint(credentialRef: string, role: Role, signal: AbortSignal): Promise<PrivateEndpoint> {
    this.assertLease(this.plan);
    if (credentialRef !== this.credentialRef) throw new Error("native_swap_credential_reference_invalid");
    const binding = await this.connection(role, signal); if (!binding) throw new Error("native_swap_endpoint_unknown");
    const endpoint = await this.native.driverEndpoint(binding.launchId, binding.birth, signal);
    return { url: endpoint.baseUrl, token: endpoint.token };
  }
}
